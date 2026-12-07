import { describe, expect, it } from "vitest";

import { ERROR_LOG_URL_REMOVED_WARNING, loadEnv } from "@/config/env";

/** O mínimo que a validação exige, fora do ambiente da suíte. */
const BASE_ENV = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://localhost:5432/env-test",
  JWT_SECRET: "env-test-secret-with-16-chars",
};

describe("loadEnv", () => {
  describe("DATABASE_URL", () => {
    const PASSWORD = "Senha-Reconhecivel-123";
    const RDS_HOST = "app-prod.abc123.us-east-1.rds.amazonaws.com";
    const RDS_URL = `postgresql://admin:${PASSWORD}@${RDS_HOST}:5432/app`;
    const UNPARSABLE_URL_MESSAGE =
      "DATABASE_URL inválida: não foi possível interpretar a URL de conexão. Use postgresql://usuário:senha@host:porta/banco, com os caracteres especiais da senha codificados (ex.: %23 para #).";

    /** Mensagem do erro de `loadEnv` (vazia se não lançar). */
    function loadEnvErrorFor(databaseUrl: string): string {
      try {
        loadEnv({ ...BASE_ENV, DATABASE_URL: databaseUrl });
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }

      return "";
    }

    it("banco remoto com `sslmode` derruba a subida, sem ecoar senha nem host", () => {
      const message = loadEnvErrorFor(`${RDS_URL}?sslmode=no-verify`);

      expect(message).toContain(
        "DATABASE_URL de banco remoto não pode ter parâmetros de SSL (sslmode): a API conecta sempre com TLS validado pela CA da AWS. Remova-os da URL.",
      );
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain("rds.amazonaws.com");
    });

    it("lista todos os parâmetros de SSL encontrados", () => {
      expect(() =>
        loadEnv({ ...BASE_ENV, DATABASE_URL: `${RDS_URL}?sslrootcert=/ca.pem&sslmode=verify-full` }),
      ).toThrow("não pode ter parâmetros de SSL (sslmode, sslrootcert)");
    });

    it("acha o parâmetro de SSL com o nome codificado na URL", () => {
      expect(() => loadEnv({ ...BASE_ENV, DATABASE_URL: `${RDS_URL}?ssl%6dode=no-verify` })).toThrow(
        "não pode ter parâmetros de SSL (sslmode)",
      );
    });

    // O `URL` recusa estes formatos, mas o `pg-connection-string` tenta de novo (troca o host vazio por um falso,
    // codifica espaço e `%` solto) e lê `?host=` e `sslmode=no-verify`: o driver conectaria sem validar o certificado.
    it.each([
      ["host vazio com ?host=", `postgresql://admin:${PASSWORD}@/app?host=${RDS_HOST}&sslmode=no-verify`],
      ["espaço depois do host", `postgresql://admin:${PASSWORD}@${RDS_HOST} :5432/app?sslmode=no-verify`],
      [
        "espaço e `%` malformado no host",
        `postgresql://admin:${PASSWORD}@app prod%zz.${RDS_HOST}/app?sslmode=no-verify`,
      ],
    ])("URL que o `URL` não interpreta derruba a subida, sem ecoar senha nem host: %s", (_label, databaseUrl) => {
      const message = loadEnvErrorFor(databaseUrl);

      expect(message).toContain(UNPARSABLE_URL_MESSAGE);
      expect(message).not.toContain(PASSWORD);
      expect(message).not.toContain("rds.amazonaws.com");
    });

    // Espaço no caminho e `%` malformado sozinhos não impedem o `URL` de interpretar: a recusa de SSL vale.
    it.each([
      ["espaço no caminho", `postgresql://admin:${PASSWORD}@${RDS_HOST}:5432/my app?sslmode=no-verify`],
      ["`%` malformado na senha", `postgresql://admin:${PASSWORD}%zz@${RDS_HOST}:5432/app?sslmode=no-verify`],
    ])("URL estranha mas interpretável com `sslmode` cai na recusa de SSL: %s", (_label, databaseUrl) => {
      expect(loadEnvErrorFor(databaseUrl)).toContain("não pode ter parâmetros de SSL (sslmode)");
    });

    it("URL sem host derruba a subida (o driver cairia no PGHOST da máquina)", () => {
      expect(loadEnvErrorFor("postgresql:///app")).toContain(
        "DATABASE_URL inválida: a URL de conexão precisa ter o host (ex.: localhost ou o endpoint do RDS).",
      );
    });

    it("vazia: só o erro de obrigatória", () => {
      const message = loadEnvErrorFor("");

      expect(message).toContain("DATABASE_URL é obrigatória.");
      expect(message).not.toContain("DATABASE_URL inválida");
    });

    it("banco remoto sem parâmetros de SSL passa", () => {
      expect(loadEnv({ ...BASE_ENV, DATABASE_URL: `${RDS_URL}?schema=public` }).DATABASE_URL).toBe(
        `${RDS_URL}?schema=public`,
      );
    });

    it("banco local com `sslmode=disable` passa", () => {
      const databaseUrl = "postgresql://postgres:postgres@localhost:5432/app?sslmode=disable";

      expect(loadEnv({ ...BASE_ENV, DATABASE_URL: databaseUrl }).DATABASE_URL).toBe(databaseUrl);
    });
  });

  describe("CORS_ORIGINS", () => {
    it("separa a lista por vírgula, sem espaços nem itens vazios", () => {
      const env = loadEnv({ ...BASE_ENV, CORS_ORIGINS: " http://a.example.com , https://b.example.com ," });

      expect(env.corsOrigins).toEqual(["http://a.example.com", "https://b.example.com"]);
    });

    it.each(["*", "http://a.example.com, *"])("recusa `*` (%s): a sessão usa cookie", (origins) => {
      expect(() => loadEnv({ ...BASE_ENV, CORS_ORIGINS: origins })).toThrow(
        "CORS_ORIGINS não aceita `*`: a sessão usa cookie (credenciais); liste as origens permitidas.",
      );
    });
  });

  describe("AUDIT_RETENTION_ENABLED", () => {
    it("ligada por padrão fora de teste (ausente ou vazia)", () => {
      expect(loadEnv(BASE_ENV).auditRetentionEnabled).toBe(true);
      expect(loadEnv({ ...BASE_ENV, AUDIT_RETENTION_ENABLED: "" }).auditRetentionEnabled).toBe(true);
      expect(loadEnv({ ...BASE_ENV, NODE_ENV: "production" }).auditRetentionEnabled).toBe(true);
    });

    it("desligada com `false`", () => {
      expect(loadEnv({ ...BASE_ENV, AUDIT_RETENTION_ENABLED: "false" }).auditRetentionEnabled).toBe(false);
    });

    it("sempre desligada em teste", () => {
      expect(loadEnv({ ...BASE_ENV, NODE_ENV: "test", AUDIT_RETENTION_ENABLED: "true" }).auditRetentionEnabled).toBe(
        false,
      );
    });

    it("recusa valor que não seja true ou false", () => {
      expect(() => loadEnv({ ...BASE_ENV, AUDIT_RETENTION_ENABLED: "sim" })).toThrow("AUDIT_RETENTION_ENABLED");
    });
  });

  describe("SINGLE_TENANT", () => {
    it("ligada por padrão fora de teste (ausente ou vazia)", () => {
      expect(loadEnv(BASE_ENV).singleTenant).toBe(true);
      expect(loadEnv({ ...BASE_ENV, SINGLE_TENANT: "" }).singleTenant).toBe(true);
      expect(loadEnv({ ...BASE_ENV, NODE_ENV: "production" }).singleTenant).toBe(true);
    });

    it("desligada com `false`", () => {
      expect(loadEnv({ ...BASE_ENV, SINGLE_TENANT: "false" }).singleTenant).toBe(false);
      expect(loadEnv({ ...BASE_ENV, NODE_ENV: "production", SINGLE_TENANT: "false" }).singleTenant).toBe(false);
    });

    it("desligada por padrão em teste, e ligada em teste com `true`", () => {
      expect(loadEnv({ ...BASE_ENV, NODE_ENV: "test" }).singleTenant).toBe(false);
      expect(loadEnv({ ...BASE_ENV, NODE_ENV: "test", SINGLE_TENANT: "true" }).singleTenant).toBe(true);
    });

    it("recusa valor que não seja true ou false", () => {
      expect(() => loadEnv({ ...BASE_ENV, SINGLE_TENANT: "1" })).toThrow("SINGLE_TENANT");
    });
  });

  describe("POSTHOG_API_KEY e POSTHOG_HOST", () => {
    const POSTHOG_ENV = { POSTHOG_API_KEY: "phc_test_key", POSTHOG_HOST: "https://eu.i.posthog.com" };

    it("com chave e host, `posthog` leva os dois", () => {
      expect(loadEnv({ ...BASE_ENV, ...POSTHOG_ENV }).posthog).toEqual({
        apiKey: "phc_test_key",
        host: "https://eu.i.posthog.com",
      });
    });

    it("opcionais: sem as duas, `posthog` é `null`", () => {
      const env = loadEnv(BASE_ENV);

      expect(env.posthog).toBeNull();
      expect(env.POSTHOG_API_KEY).toBeUndefined();
      expect(env.POSTHOG_HOST).toBeUndefined();
    });

    it("vazia vira `undefined` e `posthog` é `null`", () => {
      const env = loadEnv({ ...BASE_ENV, POSTHOG_API_KEY: "", POSTHOG_HOST: "" });

      expect(env.POSTHOG_API_KEY).toBeUndefined();
      expect(env.POSTHOG_HOST).toBeUndefined();
      expect(env.posthog).toBeNull();
    });

    it("chave sem host: `posthog` é `null`, sem derrubar a subida", () => {
      const env = loadEnv({ ...BASE_ENV, POSTHOG_API_KEY: "phc_test_key" });

      expect(env.posthog).toBeNull();
      expect(env.POSTHOG_API_KEY).toBe("phc_test_key");
    });

    it("host sem chave: `posthog` é `null`", () => {
      expect(loadEnv({ ...BASE_ENV, POSTHOG_HOST: "https://eu.i.posthog.com" }).posthog).toBeNull();
    });

    it("recusa host que não seja URL", () => {
      expect(() => loadEnv({ ...BASE_ENV, ...POSTHOG_ENV, POSTHOG_HOST: "eu.i.posthog" })).toThrow("POSTHOG_HOST");
    });
  });

  describe("ERROR_LOG_URL (removida)", () => {
    it("ainda definida: sobe e expõe o aviso de que o canal saiu e o PostHog assumiu", () => {
      const env = loadEnv({ ...BASE_ENV, ERROR_LOG_URL: "https://errors.example.com/hook" });

      expect(env.errorLogUrlRemovedWarning).toBe(ERROR_LOG_URL_REMOVED_WARNING);
      expect(env.errorLogUrlRemovedWarning).toContain("ERROR_LOG_URL não é mais usada");
      expect(env.errorLogUrlRemovedWarning).toContain("PostHog");
      expect(env).not.toHaveProperty("ERROR_LOG_URL");
    });

    it("ausente ou vazia: sem aviso", () => {
      expect(loadEnv(BASE_ENV).errorLogUrlRemovedWarning).toBeNull();
      expect(loadEnv({ ...BASE_ENV, ERROR_LOG_URL: "" }).errorLogUrlRemovedWarning).toBeNull();
    });
  });
});
