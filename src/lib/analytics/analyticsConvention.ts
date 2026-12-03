/**
 * Vocabulário de analytics compartilhado pelos três templates (server, web, mobile). O conteúdo é copiado literalmente
 * nos três repositórios: mudar um nome aqui é mudar o contrato dos três.
 */

/** Eventos de produto. Nenhum evento com `$`: esses são reservados ao próprio PostHog (`$pageview`, `$screen`...). */
export const ANALYTICS_EVENTS = {
  USER_SIGNED_IN: "user_signed_in",
  USER_SIGNED_OUT: "user_signed_out",
  USER_REGISTERED: "user_registered",
  JOB_EXECUTED: "job_executed",
} as const;

export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS];

/** Origem do evento. O back usa `server`; a lista é a mesma nos três templates. */
export const ANALYTICS_PLATFORMS = ["server", "web", "mobile"] as const;

/** Chaves que nunca saem para o analytics, canal externo: credencial e dado pessoal (LGPD). */
export const FORBIDDEN_PROPERTY_KEYS = ["password", "token", "authorization", "cpf", "cnpj", "email"] as const;

type ForbiddenPropertyKey = (typeof FORBIDDEN_PROPERTY_KEYS)[number];

/** Propriedades enviadas em todo evento. */
export interface AnalyticsGlobalProperties {
  app_environment: string;
  app_platform: (typeof ANALYTICS_PLATFORMS)[number];
  app_name: string;
  app_version: string;
  /** Só quando o evento tem empresa; sem empresa (job, usuário sem empresa) o campo é omitido, nunca `null` ou vazio. */
  company_id?: string;
  is_internal: boolean;
}

/** Recusa no tipo as chaves proibidas, inclusive quando chegam por spread (que escapa da checagem de excesso). */
type WithoutForbiddenKeys<Properties> = Properties & Partial<Record<ForbiddenPropertyKey, never>>;

/** Propriedades aceitas por evento. Por ora, cada evento aceita exatamente as globais. */
export type AnalyticsEventProperties = Record<AnalyticsEventName, WithoutForbiddenKeys<AnalyticsGlobalProperties>>;

/** Payload de captura: amarra o evento às propriedades dele. */
export interface AnalyticsCapture<Event extends AnalyticsEventName = AnalyticsEventName> {
  distinctId: string;
  event: Event;
  properties: AnalyticsEventProperties[Event];
}
