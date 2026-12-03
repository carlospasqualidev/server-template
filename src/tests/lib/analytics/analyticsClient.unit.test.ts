import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type AnalyticsDeps, type AnalyticsLogger, createAnalytics } from "@/lib/analytics/analyticsClient";
import { ANALYTICS_EVENTS } from "@/lib/analytics/analyticsConvention";

/** Cliente falso do `posthog-node`: a suíte não instancia o SDK real, não abre rede nem usa chave real. */
const posthogMock = vi.hoisted(() => {
  const client = {
    capture: vi.fn(),
    captureException: vi.fn(),
    register: vi.fn(),
    shutdown: vi.fn(),
    on: vi.fn(),
  };
  const PostHog = vi.fn(function PostHog() {
    return client;
  });

  return { client, PostHog };
});

vi.mock("posthog-node", () => ({ PostHog: posthogMock.PostHog }));

const { client, PostHog } = posthogMock;

const ACTIVE_DEPS: AnalyticsDeps = {
  posthog: { apiKey: "phc_test_key", host: "https://eu.i.posthog.com" },
  hasApiKeyWithoutHost: false,
  isProduction: true,
  appEnvironment: "Produção",
  appName: "ServerTest",
  appVersion: "9.9.9",
};

const CAPTURE_INPUT = {
  distinctId: "user-1",
  event: ANALYTICS_EVENTS.USER_SIGNED_IN,
  properties: { company_id: "company-1", is_internal: false },
};

/** Deixa as promessas encadeadas (`register` → `capture`) correrem. */
async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function createLogger() {
  return { warn: vi.fn<AnalyticsLogger["warn"]>() };
}

beforeEach(() => {
  PostHog.mockClear();
  client.capture.mockReset();
  client.captureException.mockReset();
  client.register.mockReset().mockResolvedValue(undefined);
  client.shutdown.mockReset().mockResolvedValue(undefined);
  client.on.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createAnalytics: inerte", () => {
  it.each<[string, Partial<AnalyticsDeps>]>([
    ["fora de produção", { isProduction: false }],
    ["fora de produção com chave sem host", { isProduction: false, posthog: null, hasApiKeyWithoutHost: true }],
    ["sem chave (ou chave vazia) em produção", { posthog: null }],
  ])("%s: não instancia o SDK, não chama `fetch` nem loga", async (_label, overrides) => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const logger = createLogger();
    const analytics = createAnalytics({ ...ACTIVE_DEPS, ...overrides });

    analytics.start(logger);
    expect(analytics.capture(CAPTURE_INPUT)).toBeUndefined();
    await analytics.shutdown(100);
    await flushPromises();

    expect(PostHog).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("chave sem host em produção: não instancia e avisa uma vez só", async () => {
    const logger = createLogger();
    const analytics = createAnalytics({ ...ACTIVE_DEPS, posthog: null, hasApiKeyWithoutHost: true });

    analytics.start(logger);
    analytics.start(logger);
    analytics.capture(CAPTURE_INPUT);
    analytics.capture(CAPTURE_INPUT);
    await analytics.shutdown(100);

    expect(PostHog).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { missing: "POSTHOG_HOST" },
      "POSTHOG_API_KEY sem POSTHOG_HOST: analytics desligado",
    );
  });

  it("falha ao instanciar o SDK: avisa e fica inerte, sem lançar", () => {
    const failure = new Error("chave inválida");
    PostHog.mockImplementationOnce(function PostHog() {
      throw failure;
    });
    const logger = createLogger();
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.start(logger);
    expect(() => analytics.capture(CAPTURE_INPUT)).not.toThrow();

    expect(PostHog).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      { err: failure },
      "Falha ao iniciar o cliente do PostHog: analytics desligado",
    );
  });
});

describe("createAnalytics: ativo", () => {
  it("instancia uma vez com chave e host, sem `enableExceptionAutocapture`, e registra as quatro globais", () => {
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.start(createLogger());
    analytics.start(createLogger());
    analytics.capture(CAPTURE_INPUT);

    expect(PostHog).toHaveBeenCalledTimes(1);
    expect(PostHog).toHaveBeenCalledWith("phc_test_key", { host: "https://eu.i.posthog.com" });
    expect(client.register).toHaveBeenCalledTimes(1);
    expect(client.register).toHaveBeenCalledWith({
      app_environment: "Produção",
      app_platform: "server",
      app_name: "ServerTest",
      app_version: "9.9.9",
    });
  });

  it("envia o evento com as propriedades dele, sem `options` quando `processPersonProfile` não vem", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.capture(CAPTURE_INPUT);
    await flushPromises();

    expect(client.capture).toHaveBeenCalledWith({
      distinctId: "user-1",
      event: "user_signed_in",
      properties: { company_id: "company-1", is_internal: false },
    });
  });

  it("`processPersonProfile: false` vai em `options.process_person_profile` (evento sem pessoa)", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.capture({
      distinctId: "job-run-1",
      event: ANALYTICS_EVENTS.JOB_EXECUTED,
      properties: { is_internal: true },
      processPersonProfile: false,
    });
    await flushPromises();

    expect(client.capture).toHaveBeenCalledWith({
      distinctId: "job-run-1",
      event: "job_executed",
      properties: { is_internal: true },
      options: { process_person_profile: false },
    });
  });

  it("descarta chave `undefined` e chave proibida que passe pelo tipo, em qualquer caixa", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);
    const properties = {
      company_id: undefined,
      is_internal: false,
      email: "maria@example.com",
      Password: "segredo",
      token: "abc",
      authorization: "Bearer abc",
      cpf: "12345678909",
      cnpj: "11222333000181",
    } as unknown as (typeof CAPTURE_INPUT)["properties"];

    analytics.capture({ ...CAPTURE_INPUT, properties });
    await flushPromises();

    expect(client.capture).toHaveBeenCalledTimes(1);
    expect(client.capture.mock.calls[0]?.[0]).toEqual({
      distinctId: "user-1",
      event: "user_signed_in",
      properties: { is_internal: false },
    });
    expect(Object.keys(client.capture.mock.calls[0]?.[0].properties)).toEqual(["is_internal"]);
  });

  it("`personProperties` vai em `properties.$set` (propriedade de pessoa do PostHog)", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.capture({ ...CAPTURE_INPUT, personProperties: { company_id: "company-1" } });
    await flushPromises();

    expect(client.capture).toHaveBeenCalledWith({
      distinctId: "user-1",
      event: "user_signed_in",
      properties: { company_id: "company-1", is_internal: false, $set: { company_id: "company-1" } },
    });
  });

  it("`$set` passa pela mesma limpeza: sem chave proibida em qualquer caixa, e não vai quando fica vazio", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);
    const withForbidden = {
      company_id: "company-1",
      Email: "maria@example.com",
      cpf: "12345678909",
    } as unknown as { company_id: string };
    const onlyForbidden = { company_id: undefined, email: "maria@example.com" } as unknown as { company_id: string };

    analytics.capture({ ...CAPTURE_INPUT, personProperties: withForbidden });
    analytics.capture({ ...CAPTURE_INPUT, personProperties: onlyForbidden });
    analytics.capture({ ...CAPTURE_INPUT, personProperties: {} });
    await flushPromises();

    expect(client.capture.mock.calls.map(([message]) => message.properties)).toEqual([
      { company_id: "company-1", is_internal: false, $set: { company_id: "company-1" } },
      { company_id: "company-1", is_internal: false },
      { company_id: "company-1", is_internal: false },
    ]);
  });

  it("evento antes de o `register()` terminar espera por ele", async () => {
    let finishRegister: () => void = () => undefined;
    client.register.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishRegister = resolve;
      }),
    );
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.capture(CAPTURE_INPUT);
    await flushPromises();
    expect(client.capture).not.toHaveBeenCalled();

    finishRegister();
    await flushPromises();
    expect(client.capture).toHaveBeenCalledTimes(1);
  });

  it("`register()` que falha: avisa e os eventos seguem", async () => {
    const failure = new Error("register falhou");
    client.register.mockRejectedValueOnce(failure);
    const logger = createLogger();
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.start(logger);
    analytics.capture(CAPTURE_INPUT);
    await flushPromises();

    expect(logger.warn).toHaveBeenCalledWith({ err: failure }, "Falha ao registrar as propriedades globais do PostHog");
    expect(client.capture).toHaveBeenCalledTimes(1);
  });

  it("`capture` do SDK que lança: não propaga, não devolve promessa e avisa", async () => {
    const failure = new Error("fila cheia");
    client.capture.mockImplementationOnce(() => {
      throw failure;
    });
    const logger = createLogger();
    const analytics = createAnalytics(ACTIVE_DEPS);
    analytics.start(logger);

    expect(analytics.capture(CAPTURE_INPUT)).toBeUndefined();
    await flushPromises();

    expect(logger.warn).toHaveBeenCalledWith({ err: failure }, "Falha ao enfileirar evento no PostHog");
  });

  it("erro de envio emitido pelo SDK vai para o log com `warn`", () => {
    const logger = createLogger();
    const analytics = createAnalytics(ACTIVE_DEPS);
    analytics.start(logger);

    const [eventName, onError] = client.on.mock.calls[0] ?? [];
    const failure = new Error("503 do PostHog");
    (onError as (error: unknown) => void)(failure);

    expect(eventName).toBe("error");
    expect(logger.warn).toHaveBeenCalledWith({ err: failure }, "Falha ao enviar eventos ao PostHog");
  });
});

describe("createAnalytics: captureException", () => {
  const EXCEPTION_PROPERTIES = {
    company_id: "company-1",
    is_internal: false,
    request_id: "req-1",
    http_method: "GET",
    url: "/api/client/users?search=[omitido]",
  };

  function exceptionInput(error = new Error("P1001")) {
    return { distinctId: "user-1", error, properties: EXCEPTION_PROPERTIES };
  }

  it("inerte (fora de produção ou sem chave): não instancia o SDK nem loga", async () => {
    const logger = createLogger();

    for (const overrides of [{ isProduction: false }, { posthog: null }]) {
      const analytics = createAnalytics({ ...ACTIVE_DEPS, ...overrides });
      analytics.start(logger);
      expect(analytics.captureException(exceptionInput())).toBeUndefined();
    }
    await flushPromises();

    expect(PostHog).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("envia o próprio erro ao `captureException` do SDK, com `distinctId` e as propriedades da requisição", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);
    const error = new Error("P1001");

    analytics.captureException({ ...exceptionInput(error), personProperties: { company_id: "company-1" } });
    await flushPromises();

    expect(client.captureException).toHaveBeenCalledTimes(1);
    expect(client.captureException).toHaveBeenCalledWith(error, {
      distinctId: "user-1",
      properties: { ...EXCEPTION_PROPERTIES, $set: { company_id: "company-1" } },
    });
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("anônima: `processPersonProfile: false` vai em `options.process_person_profile`", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);
    const { company_id: _companyId, ...anonymousProperties } = EXCEPTION_PROPERTIES;

    analytics.captureException({
      distinctId: "anon-1",
      error: new Error("unknown"),
      properties: anonymousProperties,
      processPersonProfile: false,
    });
    await flushPromises();

    expect(client.captureException.mock.calls[0]?.[1]).toEqual({
      distinctId: "anon-1",
      properties: anonymousProperties,
      options: { process_person_profile: false },
    });
  });

  it("propriedades passam pela mesma limpeza: sem chave proibida nem `undefined`", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);
    const properties = {
      ...EXCEPTION_PROPERTIES,
      company_id: undefined,
      Authorization: "Bearer abc",
      email: "maria@example.com",
    } as unknown as typeof EXCEPTION_PROPERTIES;

    analytics.captureException({ ...exceptionInput(), properties });
    await flushPromises();

    expect(Object.keys(client.captureException.mock.calls[0]?.[1].properties).sort()).toEqual([
      "http_method",
      "is_internal",
      "request_id",
      "url",
    ]);
  });

  it("`captureException` do SDK que lança: não propaga e avisa; depois do `shutdown`, não envia", async () => {
    const failure = new Error("fila cheia");
    client.captureException.mockImplementationOnce(() => {
      throw failure;
    });
    const logger = createLogger();
    const analytics = createAnalytics(ACTIVE_DEPS);
    analytics.start(logger);

    expect(() => analytics.captureException(exceptionInput())).not.toThrow();
    await flushPromises();
    await analytics.shutdown(100);
    analytics.captureException(exceptionInput());
    await flushPromises();

    expect(logger.warn).toHaveBeenCalledWith({ err: failure }, "Falha ao enfileirar exception no PostHog");
    expect(client.captureException).toHaveBeenCalledTimes(1);
  });
});

describe("createAnalytics: shutdown", () => {
  it("envia a fila com o teto dado depois dos eventos pendentes, e é idempotente", async () => {
    const analytics = createAnalytics(ACTIVE_DEPS);

    analytics.capture(CAPTURE_INPUT);
    await analytics.shutdown(1_234);
    await analytics.shutdown(1_234);
    analytics.capture(CAPTURE_INPUT);
    await flushPromises();

    expect(client.shutdown).toHaveBeenCalledTimes(1);
    expect(client.shutdown).toHaveBeenCalledWith(1_234);
    expect(client.capture).toHaveBeenCalledTimes(1);
    expect(client.capture.mock.invocationCallOrder[0]).toBeLessThan(
      client.shutdown.mock.invocationCallOrder[0] ?? Number.NaN,
    );
  });

  it("sem evento nem `start`, não instancia o SDK só para encerrar", async () => {
    await createAnalytics(ACTIVE_DEPS).shutdown(100);

    expect(PostHog).not.toHaveBeenCalled();
  });

  it("`shutdown()` do SDK que rejeita: avisa e resolve", async () => {
    const failure = new Error("rede caiu");
    client.shutdown.mockRejectedValueOnce(failure);
    const logger = createLogger();
    const analytics = createAnalytics(ACTIVE_DEPS);
    analytics.start(logger);

    await expect(analytics.shutdown(100)).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith({ err: failure }, "Falha ao encerrar o cliente do PostHog");
  });

  it("`shutdown()` do SDK que passa do teto: avisa e resolve no teto", async () => {
    vi.useFakeTimers();
    client.shutdown.mockReturnValueOnce(new Promise<void>(() => undefined));
    const logger = createLogger();
    const analytics = createAnalytics(ACTIVE_DEPS);
    analytics.start(logger);

    const closing = analytics.shutdown(2_000);
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(closing).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      { timeoutMs: 2_000 },
      "O PostHog não terminou de enviar a fila no prazo do encerramento",
    );
  });
});
