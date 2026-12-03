import { createRequire } from "node:module";

import { PostHog } from "posthog-node";
import { z } from "zod";

import { ANALYTICS_SHUTDOWN_TIMEOUT_MS } from "@/config/constants";
import { env } from "@/config/env";
import {
  type AnalyticsEventName,
  type AnalyticsGlobalProperties,
  FORBIDDEN_PROPERTY_KEYS,
} from "@/lib/analytics/analyticsConvention";

/** O que o cliente usa do logger: o `app.log` do Fastify serve. */
export interface AnalyticsLogger {
  warn(object: object, message: string): void;
}

/** Quem gerou o evento: comum ao evento de produto e à exception. */
interface AnalyticsIdentityInput {
  distinctId: string;
  /**
   * Propriedades da pessoa, enviadas em `properties.$set` (idempotente: pode ir em todo evento). Só `company_id`; nunca
   * nome nem e-mail. Sem nada a enviar, o `$set` não vai.
   */
  personProperties?: Pick<AnalyticsGlobalProperties, "company_id">;
  /** `false` envia o evento sem criar nem atualizar pessoa no PostHog (evento sem usuário, como o de job). */
  processPersonProfile?: boolean;
}

/** Um evento do back. As globais de app (`app_*`) vão pelo `register()` do cliente; aqui só o que muda por evento. */
export interface AnalyticsCaptureInput extends AnalyticsIdentityInput {
  event: AnalyticsEventName;
  properties: Pick<AnalyticsGlobalProperties, "company_id" | "is_internal">;
}

/** Propriedades de uma exception do back: as do evento e as da requisição em que ela aconteceu. */
export interface AnalyticsExceptionProperties extends Pick<AnalyticsGlobalProperties, "company_id" | "is_internal"> {
  request_id: string;
  http_method: string;
  /** Com a busca (`search`) mascarada, como no log de requisição. */
  url: string;
}

/** Um erro do back (500). O SDK monta a exception só do `name`, `message` e `stack` de `error`. */
export interface AnalyticsExceptionInput extends AnalyticsIdentityInput {
  /** Já sem dado de usuário: quem chama tira a mensagem original (ver `errorHandler`). */
  error: Error;
  properties: AnalyticsExceptionProperties;
}

export interface Analytics {
  /** Liga o logger (o `buildApp` passa o `app.log`) e, quando ativo, cria o cliente. Repetido, só troca o logger. */
  start(logger: AnalyticsLogger): void;
  /** Enfileira o evento. Não lança e não devolve promessa: falha vai para o log com `warn`. */
  capture(input: AnalyticsCaptureInput): void;
  /** Enfileira a exception, nas mesmas regras de `capture` (inerte, não lança, limpeza das propriedades). */
  captureException(input: AnalyticsExceptionInput): void;
  /** Envia a fila e encerra o cliente, com espera máxima de `timeoutMs`. Não rejeita; depois da primeira, não faz nada. */
  shutdown(timeoutMs?: number): Promise<void>;
}

export interface AnalyticsDeps {
  /** `env.posthog`: chave e host, ou `null` quando falta um dos dois. */
  posthog: { apiKey: string; host: string } | null;
  /** Há chave e falta o host: o cliente fica inerte e avisa uma vez. */
  hasApiKeyWithoutHost: boolean;
  isProduction: boolean;
  appEnvironment: string;
  appName: string;
  appVersion: string;
}

interface ActiveClient {
  client: PostHog;
  /** O `register()` das globais, já com a falha tratada: os eventos esperam por ele e seguem mesmo se falhar. */
  registered: Promise<void>;
}

const SILENT_LOGGER: AnalyticsLogger = { warn: () => undefined };

const FORBIDDEN_KEYS = new Set<string>(FORBIDDEN_PROPERTY_KEYS);

/**
 * Ponto único de limpeza do payload: tira a chave de valor `undefined` (o tipo a aceita, sem
 * `exactOptionalPropertyTypes`) e a chave proibida que tenha passado pelo tipo (cast, código JS), em qualquer caixa.
 */
function sanitizeProperties(properties: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties).filter(([key, value]) => value !== undefined && !FORBIDDEN_KEYS.has(key.toLowerCase())),
  );
}

interface PreparedDelivery {
  distinctId: string;
  properties: Record<string, unknown>;
  options?: { process_person_profile: boolean };
}

/** Identidade e propriedades no formato do SDK, já limpas: o mesmo para o evento e para a exception. */
function prepareDelivery(input: AnalyticsIdentityInput & { properties: object }): PreparedDelivery {
  const personProperties = sanitizeProperties(input.personProperties ?? {});

  return {
    distinctId: input.distinctId,
    properties: {
      ...sanitizeProperties(input.properties),
      ...(Object.keys(personProperties).length > 0 ? { $set: personProperties } : {}),
    },
    ...(input.processPersonProfile === undefined
      ? {}
      : { options: { process_person_profile: input.processPersonProfile } }),
  };
}

/**
 * Cliente de analytics do back. Inerte (sem instanciar o `posthog-node`, sem rede e sem log) fora de produção ou sem
 * chave e host. O cliente nasce no primeiro `start()` ou `capture()`, para que o aviso e as falhas do `register()` já
 * saiam no logger do app. `enableExceptionAutocapture` fica desligado de propósito: ele prende listeners em
 * `uncaughtException` e `unhandledRejection` e mudaria o encerramento do servidor.
 */
export function createAnalytics(deps: AnalyticsDeps): Analytics {
  let logger = SILENT_LOGGER;
  /** `undefined`: ainda não iniciado; `null`: inerte. */
  let active: ActiveClient | null | undefined;
  let closed = false;

  function createActiveClient(): ActiveClient | null {
    if (!deps.isProduction) {
      return null;
    }

    if (!deps.posthog) {
      if (deps.hasApiKeyWithoutHost) {
        logger.warn({ missing: "POSTHOG_HOST" }, "POSTHOG_API_KEY sem POSTHOG_HOST: analytics desligado");
      }

      return null;
    }

    try {
      const client = new PostHog(deps.posthog.apiKey, { host: deps.posthog.host });
      client.on("error", (error: unknown) => logger.warn({ err: error }, "Falha ao enviar eventos ao PostHog"));
      const registered = client
        .register({
          app_environment: deps.appEnvironment,
          app_platform: "server",
          app_name: deps.appName,
          app_version: deps.appVersion,
        })
        .catch((error: unknown) => {
          logger.warn({ err: error }, "Falha ao registrar as propriedades globais do PostHog");
        });

      return { client, registered };
    } catch (error) {
      logger.warn({ err: error }, "Falha ao iniciar o cliente do PostHog: analytics desligado");

      return null;
    }
  }

  function ensureActiveClient(): ActiveClient | null {
    if (active === undefined) {
      active = createActiveClient();
    }

    return active;
  }

  /** Envia pelo cliente ativo, encadeado no `register()`: o que sai antes de ele terminar já leva as globais. */
  function enqueue(send: (client: PostHog) => void, failureMessage: string): void {
    if (closed) {
      return;
    }

    const current = ensureActiveClient();

    if (!current) {
      return;
    }

    current.registered
      .then(() => send(current.client))
      .catch((error: unknown) => logger.warn({ err: error }, failureMessage));
  }

  return {
    start(appLogger) {
      logger = appLogger;

      if (!closed) {
        ensureActiveClient();
      }
    },

    capture(input) {
      const { distinctId, properties, options } = prepareDelivery(input);
      const message = { distinctId, event: input.event, properties, ...(options ? { options } : {}) };

      enqueue((client) => client.capture(message), "Falha ao enfileirar evento no PostHog");
    },

    captureException(input) {
      const delivery = prepareDelivery(input);

      enqueue((client) => client.captureException(input.error, delivery), "Falha ao enfileirar exception no PostHog");
    },

    async shutdown(timeoutMs = ANALYTICS_SHUTDOWN_TIMEOUT_MS) {
      if (closed) {
        return;
      }

      closed = true;

      if (!active) {
        return;
      }

      const { client, registered } = active;
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), timeoutMs);
      });
      // Espera o `register()` para que os eventos encadeados nele entrem na fila antes de ela ser enviada.
      const drained = registered
        .then(() => client.shutdown(timeoutMs))
        .then(
          () => "drained" as const,
          (error: unknown) => {
            logger.warn({ err: error }, "Falha ao encerrar o cliente do PostHog");

            return "failed" as const;
          },
        );

      const outcome = await Promise.race([drained, deadline]);
      clearTimeout(timer);

      if (outcome === "timeout") {
        logger.warn({ timeoutMs }, "O PostHog não terminou de enviar a fila no prazo do encerramento");
      }
    },
  };
}

/** `version` do `package.json`. O caminho é o mesmo a partir de `src/` e de `dist/` (o `rootDir` impede o import). */
function readAppVersion(): string {
  const loadJson = createRequire(import.meta.url);
  const packageJson: unknown = loadJson("../../../package.json");

  return z.object({ version: z.string().min(1) }).parse(packageJson).version;
}

/** Cliente único do processo. O `buildApp` liga o logger (`start`) e o encerra no `onClose`. */
export const analytics = createAnalytics({
  posthog: env.posthog,
  hasApiKeyWithoutHost: Boolean(env.POSTHOG_API_KEY) && !env.POSTHOG_HOST,
  isProduction: env.isProduction,
  appEnvironment: env.PROJECT_ENVIRONMENT,
  appName: env.PROJECT_NAME,
  appVersion: readAppVersion(),
});
