import { z } from "zod";

import { findTlsUrlParams, isLocalDatabaseUrl } from "@/lib/database/databaseConnection";

/** Trata string vazia (`VAR=`) como ausente. */
const optionalString = z.preprocess((value) => (value === "" ? undefined : value), z.string().min(1).optional());

const optionalUrl = z.preprocess((value) => (value === "" ? undefined : value), z.url().optional());

const optionalLogLevel = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).optional(),
);

/** `true` ou `false`, por extenso; vazio é ausente. (`z.coerce.boolean()` leria `"false"` como verdadeiro.) */
const optionalBoolean = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .enum(["true", "false"], { message: "Use true ou false." })
    .transform((value) => value === "true")
    .optional(),
);

function splitOrigins(value: string): string[] {
  return value
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

export const ERROR_LOG_URL_REMOVED_WARNING =
  "ERROR_LOG_URL não é mais usada: o canal próprio de erro saiu e o PostHog assumiu o reporte do 500 (POSTHOG_API_KEY e POSTHOG_HOST). Remova a variável do ambiente.";

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().positive().default(8080),
    PROJECT_NAME: z.string().min(1).default("Server"),
    PROJECT_ENVIRONMENT: optionalString,
    LOG_LEVEL: optionalLogLevel,
    // Banco remoto conecta sempre com TLS validado (`buildDatabaseSsl`); um parâmetro de SSL na URL ganharia da opção
    // `ssl` do código no driver `pg`. As mensagens nunca ecoam a URL: ela tem a senha do banco.
    DATABASE_URL: z
      .string()
      // `abort`: vazia, só o erro de obrigatória (sem o de URL inválida em seguida).
      .min(1, { message: "DATABASE_URL é obrigatória.", abort: true })
      .superRefine((value, context) => {
        // URL que o `URL` não analisa, ou sem host, escaparia da recusa abaixo: o `pg-connection-string` tenta de novo
        // (codifica espaço e `%` solto, troca o host vazio por um falso) e lê `?host=` e `sslmode` assim mesmo.
        const url = URL.parse(value);

        if (!url) {
          context.addIssue({
            code: "custom",
            message:
              "DATABASE_URL inválida: não foi possível interpretar a URL de conexão. Use postgresql://usuário:senha@host:porta/banco, com os caracteres especiais da senha codificados (ex.: %23 para #).",
          });
          return;
        }

        if (url.hostname === "") {
          context.addIssue({
            code: "custom",
            message:
              "DATABASE_URL inválida: a URL de conexão precisa ter o host (ex.: localhost ou o endpoint do RDS).",
          });
          return;
        }

        const tlsParams = isLocalDatabaseUrl(value) ? [] : findTlsUrlParams(value);

        if (tlsParams.length > 0) {
          context.addIssue({
            code: "custom",
            message: `DATABASE_URL de banco remoto não pode ter parâmetros de SSL (${tlsParams.join(", ")}): a API conecta sempre com TLS validado pela CA da AWS. Remova-os da URL.`,
          });
        }
      }),
    JWT_SECRET: z.string().min(16, "JWT_SECRET precisa ter pelo menos 16 caracteres."),
    SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),
    // A sessão vai em cookie (`credentials: true`): com `*` o navegador recusa a resposta, e o espelho do CORS na
    // resposta de erro do roteador (`corsHeadersFor`) deixaria de bater com o plugin. Liste as origens.
    CORS_ORIGINS: z
      .string()
      .default("http://localhost:5173,http://localhost:4173")
      .refine(
        (value) => !splitOrigins(value).includes("*"),
        "CORS_ORIGINS não aceita `*`: a sessão usa cookie (credenciais); liste as origens permitidas.",
      ),
    AWS_ACCESS_KEY_ID: optionalString,
    AWS_SECRET_ACCESS_KEY: optionalString,
    AWS_S3_BUCKET: optionalString,
    AWS_BUCKET_REGION: optionalString,
    AUDIT_RETENTION_ENABLED: optionalBoolean,
    SINGLE_TENANT: optionalBoolean,
    POSTHOG_API_KEY: optionalString,
    POSTHOG_HOST: optionalUrl,
    // Removida: o reporte de erro passou para o PostHog. Declarada só para avisar na subida quem ainda a tem no ambiente.
    ERROR_LOG_URL: optionalString,
  })
  .transform(({ ERROR_LOG_URL, ...values }) => {
    const storage =
      values.AWS_ACCESS_KEY_ID && values.AWS_SECRET_ACCESS_KEY && values.AWS_S3_BUCKET && values.AWS_BUCKET_REGION
        ? {
            accessKeyId: values.AWS_ACCESS_KEY_ID,
            secretAccessKey: values.AWS_SECRET_ACCESS_KEY,
            bucket: values.AWS_S3_BUCKET,
            region: values.AWS_BUCKET_REGION,
          }
        : null;
    const posthog =
      values.POSTHOG_API_KEY && values.POSTHOG_HOST
        ? { apiKey: values.POSTHOG_API_KEY, host: values.POSTHOG_HOST }
        : null;
    const isTest = values.NODE_ENV === "test";

    return {
      ...values,
      PROJECT_ENVIRONMENT: values.PROJECT_ENVIRONMENT ?? values.NODE_ENV,
      isProduction: values.NODE_ENV === "production",
      isTest,
      sessionTtlSeconds: values.SESSION_TTL_HOURS * 60 * 60,
      corsOrigins: splitOrigins(values.CORS_ORIGINS),
      /** Credenciais do S3, ou `null` quando o upload não está configurado neste ambiente. */
      storage,
      /**
       * Chave e host do PostHog, ou `null` quando falta um dos dois (sem host não há para onde enviar). O cliente
       * (`@/lib/analytics/analyticsClient`) só liga em produção.
       */
      posthog,
      /**
       * O `server.ts` agenda a retenção diária da trilha de auditoria: ligada por padrão, sempre desligada em teste
       * (a suíte roda a retenção pelo service, com o relógio que escolhe).
       */
      auditRetentionEnabled: !isTest && (values.AUDIT_RETENTION_ENABLED ?? true),
      /**
       * Modo de uma empresa só: o register põe o cadastro novo na Empresa Padrão (criada por migration), como
       * `Administrador` se ela não tem nenhum ativo e sem cargo nos demais casos, em vez de criar empresa própria.
       * Ligado por padrão; em teste, desligado salvo `SINGLE_TENANT=true` (a suíte parte do banco vazio, sem a
       * Empresa Padrão).
       */
      singleTenant: values.SINGLE_TENANT ?? !isTest,
      /**
       * Aviso de migração, ou `null`: `ERROR_LOG_URL` ainda definida no ambiente não faz mais nada. O `server.ts` o
       * registra uma vez, na subida, para o 500 não deixar de ser reportado em silêncio.
       */
      errorLogUrlRemovedWarning: ERROR_LOG_URL ? ERROR_LOG_URL_REMOVED_WARNING : null,
    };
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Valida as variáveis de `source` (padrão: `process.env`). Os testes passam um ambiente próprio para provar as regras.
 */
export function loadEnv(source: Readonly<Record<string, string | undefined>> = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    throw new Error(`Variáveis de ambiente inválidas:\n${z.prettifyError(result.error)}`);
  }

  return result.data;
}

/**
 * Único ponto de leitura de `process.env`. Valida na inicialização: variável obrigatória ausente derruba a API
 * com uma mensagem clara em vez de falhar no meio de uma requisição.
 */
export const env = loadEnv();
