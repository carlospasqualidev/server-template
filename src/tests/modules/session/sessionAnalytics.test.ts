import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { type App } from "@/app";
import { env } from "@/config/env";
import { analytics } from "@/lib/analytics/analyticsClient";
import { prisma } from "@/lib/prisma";
import { DEFAULT_COMPANY } from "@/modules/session/session.defaultCompany";
import { createTestApp } from "@/tests/helpers/app";
import { createDefaultCompany, createUser, findAdminRole } from "@/tests/helpers/factories";

/**
 * Casos do recorte ADA-1 (relatório `docs/testes-ADA-1.md`) que a suíte da entrega não tinha: o modo single-tenant
 * atravessado pelo login e pelo `PATCH /users/me`, a flag desligada com a Empresa Padrão presente, o 503 sem exception
 * e a ausência de evento de produto no fluxo de sessão. A exception de usuário interno (E10) fica em
 * `src/tests/lib/errors/errorHandlerException.test.ts`, com as outras do 500.
 */

const REGISTER_URL = "/api/client/session/register";
const LOGIN_URL = "/api/client/session/login";
const LOGOUT_URL = "/api/client/session/logout";
const ME_URL = "/api/client/users/me";
const PASSWORD = "senha-forte-1";
const UNAVAILABLE_MESSAGE = "Cadastro indisponível no momento. Fale com o administrador do sistema.";

describe("ADA-1: sessão, single-tenant e analytics", () => {
  let app: App;
  const suiteSingleTenant = env.singleTenant;

  beforeAll(async () => {
    app = await createTestApp({ loginRateLimitMax: 100 });
  });

  afterEach(() => {
    env.singleTenant = suiteSingleTenant;
  });

  afterAll(async () => {
    env.singleTenant = suiteSingleTenant;
    await app.close();
  });

  function register(name: string, email: string, headers: Record<string, string> = {}) {
    return app.inject({ method: "POST", url: REGISTER_URL, headers, payload: { name, email, password: PASSWORD } });
  }

  function login(email: string, headers: Record<string, string> = {}) {
    return app.inject({ method: "POST", url: LOGIN_URL, headers, payload: { email, password: PASSWORD } });
  }

  it("T7 - flag desligada com a Empresa Padrão presente: o register cria empresa própria com Administrador", async () => {
    env.singleTenant = false;
    await createDefaultCompany();

    const response = await register("Dora", "dora@example.com");

    expect(response.statusCode).toBe(201);
    const { companyId, permissions } = response.json().user as { companyId: string; permissions: string[] };
    expect(companyId).not.toBe(DEFAULT_COMPANY.id);
    expect(permissions.length).toBeGreaterThan(0);

    const created = await prisma.user.findUniqueOrThrow({
      where: { email: "dora@example.com" },
      select: { companyId: true, userRoles: { select: { roleId: true } } },
    });
    expect(created.companyId).toBe(companyId);
    expect(created.userRoles).toEqual([{ roleId: (await findAdminRole(companyId)).id }]);
    expect(await prisma.user.count({ where: { companyId: DEFAULT_COMPANY.id } })).toBe(0);
  });

  it("T8 - single-tenant: quem se cadastrou entra pelo login web e mobile e edita o perfil, sempre com o companyId da Empresa Padrão e permissions []", async () => {
    env.singleTenant = true;
    // Com um administrador ativo: sem ele, o primeiro cadastro viraria o `Administrador` da empresa.
    await createDefaultCompany();
    await createUser({ companyId: DEFAULT_COMPANY.id });
    const registered = await register("Lia", "lia@example.com");
    expect(registered.statusCode).toBe(201);
    const userId: string = registered.json().user.id;

    const web = await login("lia@example.com");
    expect(web.statusCode).toBe(200);
    expect(web.json().user).toMatchObject({ id: userId, companyId: DEFAULT_COMPANY.id, permissions: [] });
    expect(web.json().token).toBeUndefined();
    const sessionCookie = web.cookies.find((cookie) => cookie.name === "token");
    expect(sessionCookie?.value).toBeTruthy();

    const mobile = await login("lia@example.com", { "x-client-type": "mobile" });
    expect(mobile.statusCode).toBe(200);
    expect(mobile.json().user).toMatchObject({ id: userId, companyId: DEFAULT_COMPANY.id, permissions: [] });
    expect(mobile.json().token).toEqual(expect.any(String));

    const patched = await app.inject({
      method: "PATCH",
      url: ME_URL,
      headers: { authorization: `Bearer ${mobile.json().token}` },
      payload: { name: "Lia Souza" },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({
      message: "Perfil atualizado.",
      user: { id: userId, name: "Lia Souza", companyId: DEFAULT_COMPANY.id, permissions: [] },
    });

    const stored = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { name: true, companyId: true },
    });
    expect(stored).toEqual({ name: "Lia Souza", companyId: DEFAULT_COMPANY.id });

    const me = await app.inject({ method: "GET", url: ME_URL, cookies: { token: sessionCookie?.value ?? "" } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({
      id: userId,
      name: "Lia Souza",
      companyId: DEFAULT_COMPANY.id,
      permissions: [],
    });
  });

  it("T9 - 503 do register single-tenant, na web e no app: sem token, sem cookie, sem exception e sem evento", async () => {
    env.singleTenant = true;
    const exceptionSpy = vi.spyOn(analytics, "captureException").mockImplementation(() => undefined);
    const captureSpy = vi.spyOn(analytics, "capture").mockImplementation(() => undefined);

    const web = await register("Rui", "rui@example.com");
    const mobile = await register("Rui", "rui@example.com", { "x-client-type": "mobile" });

    for (const response of [web, mobile]) {
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ message: UNAVAILABLE_MESSAGE });
      expect(response.cookies).toEqual([]);
    }
    expect(exceptionSpy).not.toHaveBeenCalled();
    expect(captureSpy).not.toHaveBeenCalled();
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("A6 - register, login, GET e PATCH /users/me e logout não emitem evento de produto pelo back", async () => {
    const captureSpy = vi.spyOn(analytics, "capture").mockImplementation(() => undefined);
    const exceptionSpy = vi.spyOn(analytics, "captureException").mockImplementation(() => undefined);

    const registered = await register("Eva", "eva@example.com", { "x-client-type": "mobile" });
    const logged = await login("eva@example.com", { "x-client-type": "mobile" });
    const headers = { authorization: `Bearer ${logged.json().token}` };
    const me = await app.inject({ method: "GET", url: ME_URL, headers });
    const patched = await app.inject({ method: "PATCH", url: ME_URL, headers, payload: { name: "Eva Lima" } });
    const loggedOut = await app.inject({ method: "POST", url: LOGOUT_URL, headers });

    expect([registered, logged, me, patched].map((response) => response.statusCode)).toEqual([201, 200, 200, 200]);
    expect(loggedOut.statusCode).toBeLessThan(300);
    expect(captureSpy).not.toHaveBeenCalled();
    expect(exceptionSpy).not.toHaveBeenCalled();
  });
});
