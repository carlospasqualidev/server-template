import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type App } from "@/app";
import { env } from "@/config/env";
import { prisma } from "@/lib/prisma";
import { DEFAULT_COMPANY } from "@/modules/session/session.defaultCompany";
import { createTestApp } from "@/tests/helpers/app";
import { applyDefaultCompanyMigration } from "@/tests/helpers/defaultCompanyMigration";
import { createDefaultCompany, createUser, findAuditLogs } from "@/tests/helpers/factories";

const REGISTER_URL = "/api/client/session/register";
const UNAVAILABLE_MESSAGE = "Cadastro indisponível no momento. Fale com o administrador do sistema.";

describe("POST /api/client/session/register (SINGLE_TENANT ligada)", () => {
  let app: App;
  const suiteSingleTenant = env.singleTenant;

  // A suíte roda com `SINGLE_TENANT` desligada (padrão em teste): este arquivo liga o modo de uma empresa só. Muda o
  // `env` já carregado, e não por `vi.mock("@/config/env")`: o setup da suíte importa o módulo antes deste arquivo, e
  // o service receberia o `env` original.
  beforeAll(async () => {
    env.singleTenant = true;
    app = await createTestApp();
  });

  afterAll(async () => {
    env.singleTenant = suiteSingleTenant;
    await app.close();
  });

  function register(name: string, email: string, headers: Record<string, string> = {}) {
    return app.inject({
      method: "POST",
      url: REGISTER_URL,
      headers,
      payload: { name, email, password: "senha-forte-1" },
    });
  }

  it("põe o usuário na Empresa Padrão, sem cargo, sem criar empresa nem cargo, e responde 201", async () => {
    await createDefaultCompany();
    const companiesBefore = await prisma.company.count();
    const rolesBefore = await prisma.role.count();

    const response = await register("Carla", "carla@example.com");

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      success: true,
      user: {
        id: expect.any(String),
        companyId: DEFAULT_COMPANY.id,
        name: "Carla",
        email: "carla@example.com",
        image: null,
        permissions: [],
        idleTimeoutMinutes: 20,
      },
    });
    expect(response.cookies.find((cookie) => cookie.name === "token")?.value).toBeTruthy();

    const created = await prisma.user.findUniqueOrThrow({
      where: { email: "carla@example.com" },
      select: { id: true, companyId: true, userRoles: { select: { roleId: true } } },
    });
    expect(created.companyId).toBe(DEFAULT_COMPANY.id);
    expect(created.userRoles).toEqual([]);
    expect(await prisma.company.count()).toBe(companiesBefore);
    expect(await prisma.role.count()).toBe(rolesBefore);
  });

  it("com só o que a migration cria (empresa sem cargo nem usuário, sem seed), responde 201", async () => {
    await applyDefaultCompanyMigration();

    const response = await register("Rui", "rui@example.com");

    expect(response.statusCode).toBe(201);
    expect(response.json().user).toMatchObject({ companyId: DEFAULT_COMPANY.id, permissions: [] });
    expect(await prisma.company.count()).toBe(1);
    expect(await prisma.role.count()).toBe(0);
  });

  it("o segundo cadastro cai na mesma empresa", async () => {
    await createDefaultCompany();

    const first = await register("Ana", "ana@example.com");
    const second = await register("Bia", "bia@example.com");

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().user.companyId).toBe(DEFAULT_COMPANY.id);
    expect(await prisma.company.count()).toBe(1);
    expect(await prisma.user.count({ where: { companyId: DEFAULT_COMPANY.id } })).toBe(2);
  });

  it("grava a criação na trilha da Empresa Padrão e o token abre GET /users/me com permissions []", async () => {
    await createDefaultCompany();

    const response = await register("Nina", "nina@example.com", { "x-client-type": "mobile" });

    expect(response.statusCode).toBe(201);
    const userId: string = response.json().user.id;
    const audits = await findAuditLogs(DEFAULT_COMPANY.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: "create", entity: "User", entityId: userId, userId });

    const me = await app.inject({
      method: "GET",
      url: "/api/client/users/me",
      headers: { authorization: `Bearer ${response.json().token}` },
    });

    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ id: userId, companyId: DEFAULT_COMPANY.id, permissions: [] });
  });

  it("e-mail já cadastrado responde 409", async () => {
    const company = await createDefaultCompany();
    await createUser({ companyId: company.id, email: "dup@example.com" });

    const response = await register("Outra", "dup@example.com");

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ message: "E-mail já cadastrado." });
  });

  it("sem a Empresa Padrão (migration não aplicada ou linha apagada) responde 503 sem criar usuário nem empresa", async () => {
    const response = await register("Olga", "olga@example.com");

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ message: UNAVAILABLE_MESSAGE });
    expect(response.cookies).toEqual([]);
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.company.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("com a Empresa Padrão excluída responde 503 sem criar usuário nem empresa", async () => {
    await createDefaultCompany({ deletedAt: new Date("2030-01-01T00:00:00.000Z") });

    const response = await register("Pia", "pia@example.com");

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ message: UNAVAILABLE_MESSAGE });
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.company.count()).toBe(1);
    expect(await prisma.role.count()).toBe(1);
  });
});
