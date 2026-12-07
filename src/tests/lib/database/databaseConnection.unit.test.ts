import { Client } from "pg";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildDatabaseSsl,
  findTlsUrlParams,
  hostOf,
  isLocalDatabaseUrl,
  LOCAL_HOSTS,
} from "@/lib/database/databaseConnection";
import { RDS_CA_BUNDLE } from "@/lib/database/rdsCaBundle";

const RDS_URL = "postgresql://admin:secret@app-prod.abc123.us-east-1.rds.amazonaws.com:5432/app";
const LOCAL_URL = "postgresql://postgres:postgres@localhost:5433/postgres";

interface DriverSsl {
  rejectUnauthorized?: boolean;
  ca?: string;
}

/**
 * `ssl` efetivo que o driver usaria, sem conectar. `connectionParameters` não está tipado no `@types/pg` (o `Client` só
 * expõe `ssl: boolean`): o teste observa de propósito esse campo interno, porque é ali que o `pg` mescla a URL por cima
 * da opção `ssl`.
 */
function driverSslOf(client: Client): boolean | DriverSsl {
  return (client as unknown as { connectionParameters: { ssl: boolean | DriverSsl } }).connectionParameters.ssl;
}

function driverSslFor(databaseUrl: string): boolean | DriverSsl {
  return driverSslOf(new Client({ connectionString: databaseUrl, ssl: buildDatabaseSsl(databaseUrl) }));
}

describe("databaseConnection", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("LOCAL_HOSTS e hostOf", () => {
    it("lista só a própria máquina, nesta ordem", () => {
      expect([...LOCAL_HOSTS]).toEqual(["localhost", "127.0.0.1", "::1"]);
    });

    it("tira os colchetes do IPv6 e põe em minúsculas", () => {
      expect(hostOf(new URL("postgresql://u:p@[::1]:5432/db"))).toBe("::1");
      expect(hostOf(new URL("postgresql://u:p@LOCALHOST:5432/db"))).toBe("localhost");
    });
  });

  describe("isLocalDatabaseUrl", () => {
    it.each([
      "postgresql://postgres:postgres@localhost:5433/postgres",
      "postgresql://postgres:postgres@127.0.0.1:5432/postgres",
      "postgresql://postgres:postgres@[::1]:5432/postgres",
      "postgresql://postgres:postgres@LOCALHOST:5432/postgres",
    ])("aceita %s", (databaseUrl) => {
      expect(isLocalDatabaseUrl(databaseUrl)).toBe(true);
    });

    it.each([
      ["host RDS", RDS_URL],
      ["?host= (o driver usa no lugar do host)", "postgresql://u:p@localhost:5432/db?host=db.example.com"],
      ["?hostaddr=", "postgresql://u:p@localhost:5432/db?hostaddr=10.0.0.1"],
      ["serviço `postgres` do compose", "postgresql://postgres:postgres@postgres:5432/postgres"],
      ["URL inválida", "nao-e-url"],
    ])("recusa %s", (_label, databaseUrl) => {
      expect(isLocalDatabaseUrl(databaseUrl)).toBe(false);
    });
  });

  describe("findTlsUrlParams", () => {
    it("acha sslmode e sslrootcert juntos, na ordem da lista, e ignora os outros parâmetros", () => {
      expect(
        findTlsUrlParams(`${RDS_URL}?schema=public&sslrootcert=/ca.pem&connection_limit=5&sslmode=verify-full`),
      ).toEqual(["sslmode", "sslrootcert"]);
    });

    it("acha os 8 parâmetros de SSL", () => {
      const params = ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "sslpassword", "sslnegotiation"];
      const query = [...params, "uselibpqcompat"].map((param) => `${param}=x`).join("&");

      expect(findTlsUrlParams(`${RDS_URL}?${query}`)).toEqual([...params, "uselibpqcompat"]);
    });

    it("acha o parâmetro repetido uma vez só", () => {
      expect(findTlsUrlParams(`${RDS_URL}?sslmode=disable&sslmode=no-verify`)).toEqual(["sslmode"]);
    });

    it("sem parâmetros de SSL, ou URL inválida, devolve vazio", () => {
      expect(findTlsUrlParams(`${RDS_URL}?schema=public&connection_limit=5`)).toEqual([]);
      expect(findTlsUrlParams("nao-e-url")).toEqual([]);
    });
  });

  describe("buildDatabaseSsl", () => {
    it("banco local: `false` explícito, sem TLS", () => {
      expect(buildDatabaseSsl(LOCAL_URL)).toBe(false);
    });

    it("banco RDS: TLS validado pela CA da AWS", () => {
      const ssl = buildDatabaseSsl(RDS_URL);

      expect(ssl).toEqual({ ca: RDS_CA_BUNDLE, rejectUnauthorized: true });
      expect(ssl).toMatchObject({ ca: expect.stringContaining("BEGIN CERTIFICATE") });
    });

    it.each([
      ["socket unix por ?host=", "postgresql://postgres:postgres@localhost/postgres?host=/var/run/postgresql"],
      ["host.docker.internal", "postgresql://postgres:postgres@host.docker.internal:5432/postgres"],
      ["serviço `postgres` do compose", "postgresql://postgres:postgres@postgres:5432/postgres"],
    ])("nome local que não é da lista vira remoto, com TLS: %s", (_label, databaseUrl) => {
      expect(buildDatabaseSsl(databaseUrl)).toEqual({ ca: RDS_CA_BUNDLE, rejectUnauthorized: true });
    });
  });

  describe("efeito no driver `pg` (sem conectar)", () => {
    it("URL RDS sem parâmetros de SSL: o driver valida o certificado com a CA embutida", () => {
      const ssl = driverSslFor(`${RDS_URL}?schema=public`);

      expect(ssl).toMatchObject({ rejectUnauthorized: true, ca: RDS_CA_BUNDLE });
    });

    it("banco local: `false` vence o PGSSLMODE da máquina", () => {
      vi.stubEnv("PGSSLMODE", "require");

      // Controle: sem a opção `ssl`, o driver lê PGSSLMODE e ligaria TLS.
      expect(driverSslOf(new Client({ connectionString: LOCAL_URL }))).toBe(true);
      expect(driverSslFor(LOCAL_URL)).toBe(false);
    });

    // Sentinelas: provam por que o `env.ts` recusa parâmetro de SSL em URL remota. O `pg` mescla a URL por cima da
    // opção `ssl`; se uma versão futura mudar isso, estes testes avisam.
    it("sentinela: `sslmode=no-verify` na URL desliga a validação do certificado", () => {
      const ssl = driverSslFor(`${RDS_URL}?sslmode=no-verify`);

      expect(ssl).toMatchObject({ rejectUnauthorized: false });
    });

    it("sentinela: `sslmode=require` na URL apaga a CA embutida", () => {
      const ssl = driverSslFor(`${RDS_URL}?sslmode=require`);

      expect(typeof ssl).toBe("object");
      expect(ssl).not.toHaveProperty("ca");
    });
  });
});
