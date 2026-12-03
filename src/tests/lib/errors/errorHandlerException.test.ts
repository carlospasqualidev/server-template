import { afterAll, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { z } from "zod";

import { type App, buildApp } from "@/app";
import { requireSession } from "@/hooks/requireSession";
import { type Analytics, analytics } from "@/lib/analytics/analyticsClient";
import { errorHandler, NotFoundError } from "@/lib/errors";
import { createUser } from "@/tests/helpers/factories";
import { bearerHeadersFor, sessionCookiesFor } from "@/tests/helpers/session";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GENERIC_BODY = { message: "Oops! Encontramos um problema e nossa equipe foi notificada." };
const SENSITIVE = "joao@x.com";

/** Erro de banco do Prisma: nome próprio, código e mensagem longa de várias linhas, com dado e linha parecida com frame. */
function prismaLikeError(): Error {
  const message = [
    "",
    "Invalid `prisma.user.create()` invocation:",
    `  data: { email: "${SENSITIVE}" }`,
    `    at ${SENSITIVE}`,
    "Can't reach database server at `db:5432`",
  ].join("\n");

  return Object.assign(new Error(message), {
    name: "PrismaClientInitializationError",
    code: "P1001",
    clientVersion: "7.6.0",
  });
}

function noiseError(code: string): Error {
  return Object.assign(new Error(`socket fechado por ${SENSITIVE}`), { code });
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function createDeferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/** Tudo o que a exception leva: `name`, `message`, `stack`, propriedades próprias do erro e as do evento. */
function serializedException(captureSpy: MockInstance<Analytics["captureException"]>): string {
  return JSON.stringify(
    captureSpy.mock.calls.map(([{ error, ...input }]) => ({
      name: error.name,
      message: error.message,
      stack: error.stack,
      ownProperties: Object.fromEntries(Object.entries(error)),
      input,
    })),
  );
}

describe("errorHandler: exception do 500 no PostHog", () => {
  let app: App;
  let captureSpy: MockInstance<Analytics["captureException"]>;
  let thrown: unknown;
  let baseUrl: string;
  /** A rota de prova recebeu a requisição (o cliente pode abortar). */
  let arrived: Deferred;
  /** O `errorHandler` terminou (com o cliente caído não há resposta para esperar). */
  let handled: Deferred;

  beforeAll(async () => {
    app = buildApp();
    app.register(async (protectedRoutes) => {
      protectedRoutes.addHook("onRequest", requireSession);
      protectedRoutes.get("/probe/errors/protected", async () => {
        throw thrown;
      });
    });
    app.post("/probe/errors/public", async () => {
      throw thrown;
    });
    // Socket real: o `errorHandler` de verdade, embrulhado só para o teste saber quando ele terminou.
    app.register(async (socketRoutes) => {
      socketRoutes.setErrorHandler((error: Error, request, reply) => {
        try {
          return errorHandler(error, request, reply);
        } finally {
          handled.resolve();
        }
      });
      socketRoutes.post("/probe/socket/connected", async () => {
        throw thrown;
      });
      socketRoutes.post("/probe/socket/abort", async (request) => {
        const closed = new Promise((resolve) => request.raw.socket.once("close", resolve));
        arrived.resolve();
        await closed;
        throw thrown;
      });
    });
    app.get(
      "/probe/errors/validated",
      { schema: { querystring: z.object({ page: z.coerce.number().int() }) } },
      async () => ({ ok: true }),
    );
    app.get(
      "/probe/errors/bad-contract",
      { schema: { response: { 200: z.object({ id: z.string() }) } } },
      async () => ({
        id: 123 as unknown as string,
      }),
    );
    await app.ready();
    baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    thrown = undefined;
    arrived = createDeferred();
    handled = createDeferred();
    // O cliente é inerte em teste; o espião mostra o que o `errorHandler` mandou para ele.
    captureSpy = vi.spyOn(analytics, "captureException").mockImplementation(() => undefined);
  });

  /** POST com corpo JSON por socket real; aborta quando a rota já recebeu e espera o `errorHandler` terminar. */
  async function postAndAbort(): Promise<void> {
    const controller = new AbortController();
    const pending = fetch(`${baseUrl}/probe/socket/abort`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Arquivo" }),
      signal: controller.signal,
    }).catch(() => undefined);

    await arrived.promise;
    controller.abort();
    await pending;
    await handled.promise;
  }

  it("rota autenticada: sai com o usuário, a requisição e a URL mascarada; a resposta segue genérica", async () => {
    const user = await createUser({ email: "maria@example.com" });
    thrown = new Error(`falha com ${SENSITIVE}`);

    const response = await app.inject({
      method: "GET",
      url: "/probe/errors/protected?page=0&search=maria%40example.com",
      cookies: sessionCookiesFor(user.id),
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual(GENERIC_BODY);
    expect(captureSpy).toHaveBeenCalledTimes(1);

    const [input] = captureSpy.mock.calls[0] ?? [];
    expect(input).toEqual({
      distinctId: user.id,
      error: expect.any(Error),
      properties: {
        company_id: user.companyId,
        is_internal: false,
        request_id: expect.any(String),
        http_method: "GET",
        url: "/probe/errors/protected?page=0&search=[omitido]",
      },
      personProperties: { company_id: user.companyId },
    });
    expect(input?.error.name).toBe("Error");
    expect(input?.error.message).toBe("unknown");
    expect(input?.error.stack?.split("\n").at(0)).toBe("Error: unknown");
    expect(input?.error.stack?.split("\n").slice(1).length).toBeGreaterThan(0);
    expect(
      input?.error.stack
        ?.split("\n")
        .slice(1)
        .every((line) => /^\s+at /.test(line)),
    ).toBe(true);

    const serialized = serializedException(captureSpy);
    expect(serialized).not.toContain(SENSITIVE);
    expect(serialized).not.toContain("maria");
    expect(serialized.toLowerCase()).not.toContain("cookie");
    expect(serialized.toLowerCase()).not.toContain("authorization");
  });

  it("E10 - e-mail da casa (caixa mista, Bearer do app): exception com `is_internal: true`, sem o e-mail em lugar nenhum", async () => {
    const user = await createUser({ email: "Joel@AdaSoftwareHouse.com" });
    thrown = new Error("falha com Joel@AdaSoftwareHouse.com");

    const response = await app.inject({
      method: "GET",
      url: "/probe/errors/protected",
      headers: bearerHeadersFor(user.id),
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual(GENERIC_BODY);
    expect(captureSpy).toHaveBeenCalledTimes(1);
    const [input] = captureSpy.mock.calls[0] ?? [];
    expect(input?.distinctId).toBe(user.id);
    expect(input?.properties).toMatchObject({ company_id: user.companyId, is_internal: true, http_method: "GET" });
    const serialized = serializedException(captureSpy).toLowerCase();
    expect(serialized).not.toContain("adasoftwarehouse");
    expect(serialized).not.toContain("joel");
  });

  it("erro do Prisma com mensagem longa: sai só com o nome e o código, sem a mensagem em lugar nenhum", async () => {
    const user = await createUser();
    thrown = prismaLikeError();

    await app.inject({ method: "GET", url: "/probe/errors/protected", cookies: sessionCookiesFor(user.id) });

    const [input] = captureSpy.mock.calls[0] ?? [];
    expect(input?.error.name).toBe("PrismaClientInitializationError");
    expect(input?.error.message).toBe("P1001");
    expect(input?.error.stack?.split("\n").at(0)).toBe("PrismaClientInitializationError: P1001");
    // Nada do erro original além do nome: nem `code` como propriedade, nem `clientVersion`, nem `meta`.
    expect(Object.keys(input?.error ?? {})).toEqual(["name"]);

    const serialized = serializedException(captureSpy);
    expect(serialized).not.toContain(SENSITIVE);
    expect(serialized).not.toContain("Invalid");
    expect(serialized).not.toContain("db:5432");
  });

  it("valor lançado que não é `Error`: nome genérico e `unknown`, nunca o valor como texto, sem pilha", async () => {
    const user = await createUser();
    thrown = { detail: `falha com ${SENSITIVE}` };

    const response = await app.inject({
      method: "GET",
      url: "/probe/errors/protected",
      cookies: sessionCookiesFor(user.id),
    });

    expect(response.statusCode).toBe(500);
    const [input] = captureSpy.mock.calls[0] ?? [];
    expect(input?.error.name).toBe("Error");
    expect(input?.error.message).toBe("unknown");
    expect(input?.error.stack).toBeUndefined();
    expect(serializedException(captureSpy)).not.toContain(SENSITIVE);
  });

  it("rota pública: exception anônima, UUID novo por evento, sem pessoa e `is_internal: false`", async () => {
    thrown = new Error("falha no register");

    const first = await app.inject({ method: "POST", url: "/probe/errors/public" });
    await app.inject({ method: "POST", url: "/probe/errors/public" });

    expect(first.statusCode).toBe(500);
    expect(first.json()).toEqual(GENERIC_BODY);

    const [firstInput, secondInput] = captureSpy.mock.calls.map(([input]) => input);
    expect(firstInput).toEqual({
      distinctId: expect.stringMatching(UUID_PATTERN),
      error: expect.any(Error),
      properties: {
        is_internal: false,
        request_id: expect.any(String),
        http_method: "POST",
        url: "/probe/errors/public",
      },
      processPersonProfile: false,
    });
    expect(secondInput?.distinctId).toMatch(UUID_PATTERN);
    expect(secondInput?.distinctId).not.toBe(firstInput?.distinctId);
  });

  it.each([
    ["ECONNRESET", noiseError("ECONNRESET")],
    ["ECONNABORTED", noiseError("ECONNABORTED")],
    ["EPIPE", noiseError("EPIPE")],
    ["ERR_STREAM_PREMATURE_CLOSE", noiseError("ERR_STREAM_PREMATURE_CLOSE")],
    ["ABORT_ERR", noiseError("ABORT_ERR")],
    ["AbortError", Object.assign(new Error("This operation was aborted"), { name: "AbortError" })],
  ])("socket real, cliente que aborta antes da resposta (%s): não captura", async (_label, error) => {
    thrown = error;

    await postAndAbort();

    expect(captureSpy).not.toHaveBeenCalled();
  });

  it("socket real, cliente que aborta, erro que não é de desconexão: captura", async () => {
    thrown = new Error("falha interna");

    await postAndAbort();

    expect(captureSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["ECONNRESET", noiseError("ECONNRESET")],
    ["AbortError", Object.assign(new Error("This operation was aborted"), { name: "AbortError" })],
  ])(
    "socket real, POST com corpo JSON e cliente conectado (%s de integração, como o S3): responde 500 e captura",
    async (_label, error) => {
      thrown = error;

      const response = await fetch(`${baseUrl}/probe/socket/connected`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Arquivo" }),
      });

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual(GENERIC_BODY);
      expect(captureSpy).toHaveBeenCalledTimes(1);
      expect(serializedException(captureSpy)).not.toContain(SENSITIVE);
    },
  );

  it("app.inject sem corpo, cliente conectado, ECONNRESET: captura", async () => {
    thrown = noiseError("ECONNRESET");

    const response = await app.inject({ method: "POST", url: "/probe/errors/public" });

    expect(response.statusCode).toBe(500);
    expect(captureSpy).toHaveBeenCalledTimes(1);
  });

  it("mensagem trocada depois de criar o erro: a antiga, na primeira linha da pilha, não vaza (sai sem frames)", async () => {
    const error = new Error(`falha com ${SENSITIVE}\n    at ${SENSITIVE}`);
    // O V8 formata a pilha na primeira leitura: lida antes da troca, ela guarda a mensagem antiga (como num log anterior).
    expect(error.stack).toContain(SENSITIVE);
    error.message = "mensagem nova";
    thrown = error;

    await app.inject({ method: "POST", url: "/probe/errors/public" });

    const [input] = captureSpy.mock.calls[0] ?? [];
    expect(input?.error.message).toBe("unknown");
    expect(input?.error.stack).toBeUndefined();
    expect(serializedException(captureSpy)).not.toContain(SENSITIVE);
    expect(serializedException(captureSpy)).not.toContain("mensagem nova");
  });

  it("mensagem cortada para um prefixo da original depois de ler a pilha: a linha `at` da antiga não vaza, os frames reais saem", async () => {
    const error = new Error(`Falha\n    at ${SENSITIVE}`);
    expect(error.stack).toContain(SENSITIVE);
    error.message = error.message.split("\n")[0] ?? "";
    thrown = error;

    await app.inject({ method: "POST", url: "/probe/errors/public" });

    const [input] = captureSpy.mock.calls[0] ?? [];
    const [header, ...frames] = input?.error.stack?.split("\n") ?? [];
    expect(header).toBe("Error: unknown");
    expect(frames.length).toBeGreaterThan(0);
    expect(serializedException(captureSpy)).not.toContain(SENSITIVE);
    // Frames reais do V8: posição `:linha:coluna`, ou `<anonymous>`/`(native)` (ex.: `at new Promise (<anonymous>)`).
    expect(frames.some((line) => /:\d+:\d+\)?$/.test(line))).toBe(true);
    expect(frames.every((line) => /^\s+at .*(:\d+:\d+\)?|<anonymous>\)?|\(native\))$/.test(line))).toBe(true);
  });

  it.each<[string, () => unknown, string, number]>([
    ["`AppError` 404", () => new NotFoundError("Usuário não encontrado."), "/probe/errors/public", 404],
    [
      "Prisma P2025 (404)",
      () => Object.assign(new Error("Not found"), { code: "P2025", clientVersion: "7.6.0" }),
      "/probe/errors/public",
      404,
    ],
    [
      "Prisma P2002 (409)",
      () => Object.assign(new Error("Unique"), { code: "P2002", clientVersion: "7.6.0" }),
      "/probe/errors/public",
      409,
    ],
  ])("%s não captura", async (_label, buildError, url, statusCode) => {
    thrown = buildError();

    const response = await app.inject({ method: "POST", url });

    expect(response.statusCode).toBe(statusCode);
    expect(captureSpy).not.toHaveBeenCalled();
  });

  it("validação Zod (400) e erro de serialização da resposta (500) não capturam", async () => {
    const invalid = await app.inject({ method: "GET", url: "/probe/errors/validated?page=abc" });
    const badContract = await app.inject({ method: "GET", url: "/probe/errors/bad-contract" });

    expect(invalid.statusCode).toBe(400);
    expect(badContract.statusCode).toBe(500);
    expect(captureSpy).not.toHaveBeenCalled();
  });
});
