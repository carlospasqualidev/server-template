import "@fastify/request-context";

import type { AnalyticsActor } from "@/lib/analytics/analyticsIdentity";
import type { AuditRequestMetadata } from "@/lib/audit/auditContext";

declare module "@fastify/request-context" {
  interface RequestContextData {
    /** Metadados da requisição para a trilha de auditoria. Lidos só por `recordAuditService`. */
    audit: AuditRequestMetadata;
    /** Quem age, para os eventos de analytics. Preenchido por `requireSession`; ausente em rota pública. */
    analytics?: AnalyticsActor;
  }
}
