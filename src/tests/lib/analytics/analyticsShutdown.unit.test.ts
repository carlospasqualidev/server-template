import { readFileSync } from "node:fs";

import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as AppModule from "@/app";
import { ANALYTICS_SHUTDOWN_TIMEOUT_MS, AUDIT_RETENTION_SHUTDOWN_WAIT_MS } from "@/config/constants";
import type * as EnvModule from "@/config/env";
import type * as PrismaModule from "@/lib/prisma";

/**
 * Fechamento do app com o cliente de analytics ativo e inerte. O SDK e o `$disconnect` do Prisma são falsos; o ambiente
 * é o da suíte, com produção e PostHog ligados ou não por teste (o cliente único nasce no import do `app`, por isso
 * cada teste recarrega os módulos).
 */
const mocks = vi.hoisted(() => {
  const client = {
    capture: vi.fn(),
    register: vi.fn(),
    shutdown: vi.fn(),
    on: vi.fn(),
  };
  const PostHog = vi.fn(function PostHog() {
    return client;
  });

  return { client, PostHog, disconnect: vi.fn(), analyticsEnabled: { value: false } };
});

vi.mock("posthog-node", () => ({ PostHog: mocks.PostHog }));

// A fábrica do mock roda uma vez (o `vi.resetModules` não a refaz): os dois campos são lidos na hora, por getter.
vi.mock("@/config/env", async (importOriginal) => {
  const original = await importOriginal<typeof EnvModule>();

  return {
    ...original,
    env: {
      ...original.env,
      get isProduction() {
        return mocks.analyticsEnabled.value;
      },
      get posthog() {
        return mocks.analyticsEnabled.value ? { apiKey: "phc_test_key", host: "https://eu.i.posthog.com" } : null;
      },
    },
  };
});

vi.mock("@/lib/prisma", async (importOriginal) => ({
  ...(await importOriginal<typeof PrismaModule>()),
  prisma: { $disconnect: mocks.disconnect },
}));

const { client, PostHog, disconnect } = mocks;

/** Carrega o `app` do zero, com o analytics ligado ou não. */
async function loadBuildApp(analyticsEnabled: boolean): Promise<(typeof AppModule)["buildApp"]> {
  mocks.analyticsEnabled.value = analyticsEnabled;
  vi.resetModules();
  const { buildApp } = await import("@/app");

  return buildApp;
}

/** Versão lida do `package.json` da raiz, por fora do código que a envia. */
function packageVersion(): string {
  const packageJson: unknown = JSON.parse(readFileSync("package.json", "utf8"));

  return (packageJson as { version: string }).version;
}

beforeEach(() => {
  PostHog.mockClear();
  client.register.mockReset().mockResolvedValue(undefined);
  client.shutdown.mockReset().mockResolvedValue(undefined);
  client.on.mockReset();
  disconnect.mockReset().mockResolvedValue(undefined);
});

describe("encerramento do app com o analytics", () => {
  it("o teto do analytics cabe, com a espera da retenção, nos 10 s do `docker stop`", () => {
    expect(ANALYTICS_SHUTDOWN_TIMEOUT_MS).toBeLessThan(AUDIT_RETENTION_SHUTDOWN_WAIT_MS);
    expect(ANALYTICS_SHUTDOWN_TIMEOUT_MS + AUDIT_RETENTION_SHUTDOWN_WAIT_MS).toBeLessThan(10_000);
  });

  it("ativo: o `buildApp` cria o cliente com a versão do `package.json`, e o `close` drena antes de desconectar", async () => {
    const buildApp = await loadBuildApp(true);
    const app = buildApp();

    expect(PostHog).toHaveBeenCalledTimes(1);
    expect(client.register).toHaveBeenCalledWith(
      expect.objectContaining({ app_platform: "server", app_version: packageVersion() }),
    );

    await app.close();

    expect(client.shutdown).toHaveBeenCalledWith(ANALYTICS_SHUTDOWN_TIMEOUT_MS);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(client.shutdown.mock.invocationCallOrder[0]).toBeLessThan(
      disconnect.mock.invocationCallOrder[0] ?? Number.NaN,
    );
  });

  it("ativo: falha no `shutdown` do SDK vai para o log e não impede o `$disconnect`", async () => {
    const failure = new Error("rede caiu");
    client.shutdown.mockRejectedValueOnce(failure);
    const buildApp = await loadBuildApp(true);
    const app = buildApp();
    // Com o logger desligado (teste), o `app.log` é o objeto que o analytics recebeu no `start`.
    const warn = vi.spyOn(app.log, "warn");

    await expect(app.close()).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith({ err: failure }, "Falha ao encerrar o cliente do PostHog");
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("ativo: `buildApp` repetido usa o mesmo cliente e o segundo `close` não encerra de novo", async () => {
    const buildApp = await loadBuildApp(true);
    const first = buildApp();
    const second = buildApp();

    await first.close();
    await second.close();

    expect(PostHog).toHaveBeenCalledTimes(1);
    expect(client.shutdown).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it("inerte: nada é instanciado nem encerrado, e o `close` desconecta o banco", async () => {
    const buildApp = await loadBuildApp(false);
    const app = buildApp();

    await app.close();

    expect(PostHog).not.toHaveBeenCalled();
    expect(client.shutdown).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
