import { randomUUID } from "node:crypto";

import { requestContext } from "@fastify/request-context";
import { type FastifyRequest } from "fastify";

import { maskSearchInUrl } from "@/config/logger";
import { type AnalyticsCaptureInput, analytics } from "@/lib/analytics/analyticsClient";
import { type AnalyticsEventName } from "@/lib/analytics/analyticsConvention";
import { type AuthenticatedUser } from "@/lib/auth/authenticatedUser";

/** E-mail da casa: quem age com ele é tráfego interno (`is_internal`), separado do uso real nos painéis. */
const INTERNAL_EMAIL_DOMAIN = "@adasoftwarehouse.com";

/**
 * Quem age na requisição, para os eventos de analytics. Vive no contexto da requisição numa chave própria (`analytics`),
 * separada da trilha de auditoria. O e-mail não entra: só o booleano derivado dele.
 */
export interface AnalyticsActor {
  /** `user.id`: o mesmo `distinct_id` que o front e o app usam no `identify`. */
  userId: string;
  /** Empresa do usuário: no back, todo usuário tem uma (`AuthenticatedUser.companyId`). */
  companyId: string;
  isInternal: boolean;
}

export interface CaptureServerEventOptions {
  /** Só para o evento sem usuário (job, rota pública). Com usuário, vale o e-mail dele. Padrão: `false`. */
  isInternal?: boolean;
}

function isInternalEmail(email: string): boolean {
  return email.toLowerCase().endsWith(INTERNAL_EMAIL_DOMAIN);
}

/** Chamado por `requireSession`: a partir daqui, os eventos do servidor nesta requisição saem com este usuário. */
export function setAnalyticsActor(
  request: FastifyRequest,
  user: Pick<AuthenticatedUser, "id" | "email" | "companyId">,
): void {
  request.requestContext.set("analytics", {
    userId: user.id,
    companyId: user.companyId,
    isInternal: isInternalEmail(user.email),
  });
}

/**
 * Registra um evento do servidor com a identidade do contexto. Em requisição autenticada, sai com `distinctId` =
 * `user.id`, `company_id` da empresa dele (também como propriedade de pessoa, `$set`) e `is_internal` pelo e-mail.
 * Sem usuário (fora de requisição, como o job, ou rota pública), sai com um UUID novo por evento e sem criar pessoa
 * (`processPersonProfile: false`): um literal fixo juntaria todo evento do sistema numa pessoa só. Não lança.
 */
export function captureServerEvent(event: AnalyticsEventName, options: CaptureServerEventOptions = {}): void {
  const { properties, ...identity } = resolveIdentity(options.isInternal ?? false);

  analytics.capture({ ...identity, event, properties });
}

/** A requisição em que o erro aconteceu. Nada de corpo, cookie ou cabeçalho. */
export interface ServerExceptionContext {
  requestId: string;
  method: string;
  /** A URL como chegou: a busca (`search`) é mascarada aqui. */
  url: string;
}

/**
 * Registra um erro 500 como exception do PostHog, com a mesma identidade de `captureServerEvent` (usuário do contexto
 * ou anônimo, sem pessoa e `is_internal: false`). `error` já vem sem a mensagem original: o SDK lê `name`, `message` e
 * `stack` dele. Não lança.
 */
export function captureServerException(error: Error, context: ServerExceptionContext): void {
  const { properties, ...identity } = resolveIdentity(false);

  analytics.captureException({
    ...identity,
    error,
    properties: {
      ...properties,
      request_id: context.requestId,
      http_method: context.method,
      url: maskSearchInUrl(context.url),
    },
  });
}

/** Identidade do evento: o usuário do contexto da requisição ou, sem ele, um UUID novo por evento e sem pessoa. */
function resolveIdentity(anonymousIsInternal: boolean): Omit<AnalyticsCaptureInput, "event"> {
  const actor = requestContext.get("analytics");

  if (!actor) {
    return {
      distinctId: randomUUID(),
      properties: { is_internal: anonymousIsInternal },
      processPersonProfile: false,
    };
  }

  return {
    distinctId: actor.userId,
    properties: { company_id: actor.companyId, is_internal: actor.isInternal },
    personProperties: { company_id: actor.companyId },
  };
}
