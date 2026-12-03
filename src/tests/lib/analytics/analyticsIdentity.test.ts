import { afterAll, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { type App, buildApp } from "@/app";
import { requireSession } from "@/hooks/requireSession";
import { type Analytics, analytics } from "@/lib/analytics/analyticsClient";
import { ANALYTICS_EVENTS } from "@/lib/analytics/analyticsConvention";
import { captureServerEvent } from "@/lib/analytics/analyticsIdentity";
import { createUser } from "@/tests/helpers/factories";
import { bearerHeadersFor, sessionCookiesFor } from "@/tests/helpers/session";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Tudo o que chegou ao cliente de analytics, serializado: para provar que o e-mail não foi em lugar nenhum. */
function serializedCaptures(captureSpy: MockInstance<Analytics["capture"]>): string {
  return JSON.stringify(captureSpy.mock.calls);
}

describe("captureServerEvent", () => {
  let app: App;
  let captureSpy: MockInstance<Analytics["capture"]>;

  beforeAll(async () => {
    app = buildApp();
    app.register(async (protectedRoutes) => {
      protectedRoutes.addHook("onRequest", requireSession);
      protectedRoutes.post("/probe/analytics/protected", async () => {
        captureServerEvent(ANALYTICS_EVENTS.USER_SIGNED_IN);

        return { ok: true };
      });
    });
    app.post("/probe/analytics/public", async () => {
      captureServerEvent(ANALYTICS_EVENTS.USER_REGISTERED);

      return { ok: true };
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    // O cliente é inerte em teste; o espião mostra o que o ponto de captura mandou para ele.
    captureSpy = vi.spyOn(analytics, "capture").mockImplementation(() => undefined);
  });

  it("em requisição autenticada, sai com o id do usuário, a empresa dele e `$set` só com `company_id`", async () => {
    const user = await createUser({ email: "maria@example.com" });

    const response = await app.inject({
      method: "POST",
      url: "/probe/analytics/protected",
      cookies: sessionCookiesFor(user.id),
    });

    expect(response.statusCode).toBe(200);
    expect(captureSpy).toHaveBeenCalledTimes(1);
    expect(captureSpy).toHaveBeenCalledWith({
      distinctId: user.id,
      event: "user_signed_in",
      properties: { company_id: user.companyId, is_internal: false },
      personProperties: { company_id: user.companyId },
    });
    expect(serializedCaptures(captureSpy)).not.toContain("@");
  });

  it("e-mail da casa, em qualquer caixa e pelo Bearer do app: `is_internal` verdadeiro, sem o e-mail no payload", async () => {
    const user = await createUser({ email: "Fulano.Teste@AdaSoftwareHouse.COM" });

    const response = await app.inject({
      method: "POST",
      url: "/probe/analytics/protected",
      headers: bearerHeadersFor(user.id),
    });

    expect(response.statusCode).toBe(200);
    expect(captureSpy).toHaveBeenCalledWith(
      expect.objectContaining({ distinctId: user.id, properties: { company_id: user.companyId, is_internal: true } }),
    );
    expect(serializedCaptures(captureSpy).toLowerCase()).not.toContain("adasoftwarehouse");
  });

  it("domínio parecido não é interno (só o sufixo exato `@adasoftwarehouse.com`)", async () => {
    const user = await createUser({ email: "maria@adasoftwarehouse.com.br" });

    await app.inject({ method: "POST", url: "/probe/analytics/protected", cookies: sessionCookiesFor(user.id) });

    expect(captureSpy).toHaveBeenCalledWith(
      expect.objectContaining({ properties: { company_id: user.companyId, is_internal: false } }),
    );
  });

  it("rota pública (requisição sem usuário): UUID novo e sem criar pessoa", async () => {
    await app.inject({ method: "POST", url: "/probe/analytics/public" });
    await app.inject({ method: "POST", url: "/probe/analytics/public" });

    const [first, second] = captureSpy.mock.calls.map(([input]) => input);

    expect(first).toEqual({
      distinctId: expect.stringMatching(UUID_PATTERN),
      event: "user_registered",
      properties: { is_internal: false },
      processPersonProfile: false,
    });
    expect(second?.distinctId).toMatch(UUID_PATTERN);
    expect(second?.distinctId).not.toBe(first?.distinctId);
  });

  it("fora de requisição: UUID novo por evento, sem pessoa, `is_internal` das opções (padrão `false`)", async () => {
    // Uma requisição autenticada antes: o evento de fora dela não herda essa identidade.
    const user = await createUser();
    await app.inject({ method: "POST", url: "/probe/analytics/protected", cookies: sessionCookiesFor(user.id) });
    captureSpy.mockClear();

    captureServerEvent(ANALYTICS_EVENTS.JOB_EXECUTED, { isInternal: true });
    captureServerEvent(ANALYTICS_EVENTS.JOB_EXECUTED);

    const [internal, external] = captureSpy.mock.calls.map(([input]) => input);

    expect(internal).toEqual({
      distinctId: expect.stringMatching(UUID_PATTERN),
      event: "job_executed",
      properties: { is_internal: true },
      processPersonProfile: false,
    });
    expect(external).toEqual({
      distinctId: expect.stringMatching(UUID_PATTERN),
      event: "job_executed",
      properties: { is_internal: false },
      processPersonProfile: false,
    });
    expect(internal?.distinctId).not.toBe(external?.distinctId);
    expect([internal?.distinctId, external?.distinctId]).not.toContain(user.id);
    expect(internal).not.toHaveProperty("personProperties");
  });
});
