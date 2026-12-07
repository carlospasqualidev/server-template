import { type FastifyBaseLogger } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { checkDatabaseService } from "@/modules/health/services/checkDatabase.service";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn() }));

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mocks.queryRaw } }));

const WARN_MESSAGE = "Readiness: falha ao consultar o banco.";
const PASSWORD = "senha-reconhecivel-9X";
const HOST = "db-reconhecivel.example.internal";
const CONNECTION_URL = `postgresql://app_user:${PASSWORD}@${HOST}:5432/app`;

const warn = vi.fn();
const log = { warn } as unknown as FastifyBaseLogger;

/** Erro como o driver o entrega, com a URL de conexão na mensagem, na configuração e na causa. */
function errorCarryingUrl(code: string | undefined, cause?: unknown): Error {
  return Object.assign(new Error(`connect failed for ${CONNECTION_URL}`), {
    code,
    config: { connectionString: CONNECTION_URL },
    cause: cause ?? new Error(`inner ${CONNECTION_URL}`),
  });
}

beforeEach(() => {
  mocks.queryRaw.mockReset();
  warn.mockReset();
});

describe("checkDatabaseService", () => {
  it("devolve true sem registrar quando o SELECT 1 passa", async () => {
    mocks.queryRaw.mockResolvedValue([{ "?column?": 1 }]);

    await expect(checkDatabaseService(log)).resolves.toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  describe("formato do driver direto (code no erro de topo)", () => {
    it.each(["SELF_SIGNED_CERT_IN_CHAIN", "ECONNREFUSED"])("registra o code %s", async (code) => {
      mocks.queryRaw.mockRejectedValue(errorCarryingUrl(code));

      await expect(checkDatabaseService(log)).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith({ code, causeCode: undefined }, WARN_MESSAGE);
    });
  });

  describe("formato estilo Prisma (code do Prisma e code do Node na cause)", () => {
    it.each([
      ["P1011", "SELF_SIGNED_CERT_IN_CHAIN"],
      ["P1001", "ECONNREFUSED"],
    ])("registra %s com causeCode %s", async (code, causeCode) => {
      mocks.queryRaw.mockRejectedValue(
        errorCarryingUrl(code, Object.assign(new Error(CONNECTION_URL), { code: causeCode })),
      );

      await expect(checkDatabaseService(log)).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith({ code, causeCode }, WARN_MESSAGE);
    });
  });

  describe("formato real do adapter-pg (code P2010 e kind em meta.driverAdapterError.cause)", () => {
    /** Erro como o `$queryRaw` o entrega, com host e senha reconhecíveis em tudo menos nos códigos. */
    function adapterError(cause: Record<string, unknown>): Error {
      return Object.assign(new Error(`falha em ${CONNECTION_URL}`), {
        code: "P2010",
        meta: { driverAdapterError: { name: "DriverAdapterError", cause } },
      });
    }

    it.each([
      ["TlsConnectionError", { kind: "TlsConnectionError", reason: `self-signed certificate em ${HOST}` }],
      ["DatabaseNotReachable", { kind: "DatabaseNotReachable", host: HOST }],
      ["AuthenticationFailed", { kind: "AuthenticationFailed", user: "app_user", originalMessage: PASSWORD }],
    ])("registra kind %s sem host, senha nem URL", async (kind, cause) => {
      mocks.queryRaw.mockRejectedValue(adapterError(cause));

      await expect(checkDatabaseService(log)).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith({ code: "P2010", causeCode: undefined, kind }, WARN_MESSAGE);

      const serialized = JSON.stringify(warn.mock.calls);

      for (const forbidden of ["postgresql://", HOST, PASSWORD, "app_user", "self-signed"]) {
        expect(serialized).not.toContain(forbidden);
      }
    });

    it.each([
      ["meta sem driverAdapterError", { code: "P2010", meta: {} }],
      ["cause sem kind", { code: "P2010", meta: { driverAdapterError: { cause: { host: HOST } } } }],
      ["kind que não é string", { code: "P2010", meta: { driverAdapterError: { cause: { kind: 7 } } } }],
      ["meta nulo", { code: "P2010", meta: null }],
    ])("%s: kind ausente", async (_label, fields) => {
      mocks.queryRaw.mockRejectedValue(Object.assign(new Error("x"), fields));

      await checkDatabaseService(log);

      const [logged] = warn.mock.calls[0] ?? [];

      expect(logged).toEqual({ code: "P2010", causeCode: undefined, kind: undefined });
      expect((logged as { kind?: unknown }).kind).toBeUndefined();
    });
  });

  it("nunca leva URL, host, senha nem message ao log", async () => {
    const cases = [
      errorCarryingUrl("SELF_SIGNED_CERT_IN_CHAIN"),
      errorCarryingUrl("ECONNREFUSED"),
      errorCarryingUrl("P1011", Object.assign(new Error(CONNECTION_URL), { code: "SELF_SIGNED_CERT_IN_CHAIN" })),
      errorCarryingUrl("P1001", Object.assign(new Error(CONNECTION_URL), { code: "ECONNREFUSED" })),
    ];

    for (const error of cases) {
      warn.mockReset();
      mocks.queryRaw.mockRejectedValue(error);

      await checkDatabaseService(log);

      const [fields, message] = warn.mock.calls[0] ?? [];
      const serialized = JSON.stringify(warn.mock.calls);

      expect(Object.keys(fields as object).sort()).toEqual(["causeCode", "code", "kind"]);
      expect(message).toBe(WARN_MESSAGE);

      for (const forbidden of ["postgres://", "postgresql://", HOST, PASSWORD, "connect failed"]) {
        expect(serialized).not.toContain(forbidden);
      }
    }
  });

  describe("bordas", () => {
    it.each([
      ["erro sem code", new Error("falhou")],
      ["valor que não é Error", "texto lançado"],
      ["null lançado", null],
      ["cause que não é objeto", Object.assign(new Error("x"), { cause: "ECONNREFUSED" })],
      ["code que não é string", Object.assign(new Error("x"), { code: 1001, cause: { code: { nested: true } } })],
    ])("%s: um warn, code e causeCode undefined, false", async (_label, thrown) => {
      mocks.queryRaw.mockRejectedValue(thrown);

      await expect(checkDatabaseService(log)).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith({ code: undefined, causeCode: undefined }, WARN_MESSAGE);
    });

    it("ignora code que não é string e segue descendo pela cadeia", async () => {
      const deepest = { code: "ECONNREFUSED" };
      const middle = { code: 42, cause: deepest };
      mocks.queryRaw.mockRejectedValue(Object.assign(new Error("x"), { code: "P1001", cause: middle }));

      await checkDatabaseService(log);

      expect(warn).toHaveBeenCalledWith({ code: "P1001", causeCode: "ECONNREFUSED" }, WARN_MESSAGE);
    });

    it("termina numa cause circular", async () => {
      const loop: { cause?: unknown } = {};
      loop.cause = loop;
      mocks.queryRaw.mockRejectedValue(Object.assign(new Error("x"), { code: "P1001", cause: loop }));

      await expect(checkDatabaseService(log)).resolves.toBe(false);
      expect(warn).toHaveBeenCalledWith({ code: "P1001", causeCode: undefined }, WARN_MESSAGE);
    });

    it("para na profundidade 5: code mais fundo não é lido", async () => {
      let chain: unknown = { code: "ECONNREFUSED" };

      for (let level = 0; level < 5; level += 1) {
        chain = { cause: chain };
      }

      mocks.queryRaw.mockRejectedValue(Object.assign(new Error("x"), { cause: chain }));

      await checkDatabaseService(log);

      expect(warn).toHaveBeenCalledWith({ code: undefined, causeCode: undefined }, WARN_MESSAGE);
    });
  });
});
