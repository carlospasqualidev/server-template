import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type App } from "@/app";
import { env } from "@/config/env";
import { prisma } from "@/lib/prisma";
import { ADMIN_ROLE, PERMISSION_NAMES } from "@/modules/permissions/permission.catalog";
import { DEFAULT_COMPANY } from "@/modules/session/session.defaultCompany";
import { createTestApp } from "@/tests/helpers/app";
import { raceAgainstAdminChange } from "@/tests/helpers/companyAdminsLock";
import { applyDefaultCompanyMigration } from "@/tests/helpers/defaultCompanyMigration";
import {
  createDefaultCompany,
  createUser,
  findAdminRole,
  findAuditLogs,
  findRolePermissionNames,
} from "@/tests/helpers/factories";

const REGISTER_URL = "/api/client/session/register";
const UNAVAILABLE_MESSAGE = "Cadastro indisponível no momento. Fale com o administrador do sistema.";
const ALL_PERMISSIONS = [...PERMISSION_NAMES].toSorted();

/** Ids dos usuários com o cargo `Administrador` da Empresa Padrão. */
async function findDefaultCompanyAdminIds(): Promise<string[]> {
  const admins = await prisma.user.findMany({
    where: { userRoles: { some: { role: { companyId: DEFAULT_COMPANY.id, name: ADMIN_ROLE.name, isSystem: true } } } },
    select: { id: true },
  });

  return admins.map((admin) => admin.id);
}

/** Empresa Padrão como a migration mais o seed a deixam: cargo `Administrador` e um administrador ativo. */
async function createDefaultCompanyWithAdmin() {
  const company = await createDefaultCompany();
  const admin = await createUser({ companyId: company.id });

  return { company, admin };
}

describe("POST /api/client/session/register (SINGLE_TENANT ligada)", () => {
  let app: App;
  const suiteSingleTenant = env.singleTenant;

  // A suíte roda com `SINGLE_TENANT` desligada (padrão em teste): este arquivo liga o modo de uma empresa só. Muda o
  // `env` já carregado, e não por `vi.mock("@/config/env")`: o setup da suíte importa o módulo antes deste arquivo, e
  // o service receberia o `env` original.
  beforeAll(async () => {
    env.singleTenant = true;
    app = await createTestApp({ loginRateLimitMax: 100 });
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

  describe("Empresa Padrão sem administrador ativo", () => {
    it("o primeiro cadastro na empresa recém-migrada vira Administrador (cargo criado, catálogo inteiro)", async () => {
      await applyDefaultCompanyMigration();

      const response = await register("Rui", "rui@example.com");

      expect(response.statusCode).toBe(201);
      expect(response.json().user).toMatchObject({ companyId: DEFAULT_COMPANY.id, permissions: ALL_PERMISSIONS });
      expect(await prisma.company.count()).toBe(1);
      const adminRole = await findAdminRole(DEFAULT_COMPANY.id);
      expect(adminRole).toMatchObject({ isSystem: true, deletedAt: null });
      expect(await findRolePermissionNames(adminRole.id)).toEqual(ALL_PERMISSIONS);
      expect(await prisma.role.count()).toBe(1);
      expect(await findDefaultCompanyAdminIds()).toEqual([response.json().user.id]);
    });

    it("a trilha da criação registra a concessão do cargo Administrador", async () => {
      await applyDefaultCompanyMigration();

      const response = await register("Rui", "rui@example.com");

      expect(response.statusCode).toBe(201);
      const userId: string = response.json().user.id;
      expect(await findAuditLogs(DEFAULT_COMPANY.id)).toEqual([
        expect.objectContaining({
          module: "USERS",
          entity: "User",
          entityId: userId,
          action: "create",
          description: 'Criou a própria conta como "Rui".',
          before: null,
          after: {
            name: "Rui",
            email: "rui@example.com",
            image: null,
            idleTimeoutMinutes: null,
            roles: ADMIN_ROLE.name,
          },
          userId,
        }),
      ]);
    });

    it("o segundo cadastro entra sem cargo", async () => {
      await applyDefaultCompanyMigration();

      const first = await register("Ana", "ana@example.com");
      const second = await register("Bia", "bia@example.com");

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      expect(second.json().user).toMatchObject({ companyId: DEFAULT_COMPANY.id, permissions: [] });
      expect(await prisma.role.count()).toBe(1);
      expect(await findDefaultCompanyAdminIds()).toEqual([first.json().user.id]);
      expect(await prisma.user.count({ where: { companyId: DEFAULT_COMPANY.id } })).toBe(2);
    });

    it("com o cargo já existente e o único administrador bloqueado, o cadastro recebe o cargo existente", async () => {
      const company = await createDefaultCompany();
      const blocked = await createUser({ companyId: company.id, isActive: false });
      const adminRole = await findAdminRole(company.id);

      const response = await register("Caio", "caio@example.com");

      expect(response.statusCode).toBe(201);
      expect(response.json().user.permissions).toEqual(ALL_PERMISSIONS);
      expect(await prisma.role.count()).toBe(1);
      expect((await findDefaultCompanyAdminIds()).toSorted()).toEqual([blocked.id, response.json().user.id].toSorted());
      expect(
        await prisma.userRole.findMany({ where: { userId: response.json().user.id }, select: { roleId: true } }),
      ).toEqual([{ roleId: adminRole.id }]);
    });

    it("dois cadastros simultâneos: exatamente um vira Administrador", async () => {
      await applyDefaultCompanyMigration();

      const responses = await Promise.all([register("Duda", "duda@example.com"), register("Eva", "eva@example.com")]);

      expect(responses.map((response) => response.statusCode)).toEqual([201, 201]);
      const permissions = responses.map((response) => response.json().user.permissions as string[]);
      expect(permissions.filter((names) => names.length > 0)).toEqual([ALL_PERMISSIONS]);
      expect(permissions.filter((names) => names.length === 0)).toHaveLength(1);
      expect(await prisma.role.count()).toBe(1);
      expect(await findDefaultCompanyAdminIds()).toHaveLength(1);
    });

    it("cadastro enquanto outra transação dá o cargo a alguém: espera a trava e entra sem cargo", async () => {
      const company = await createDefaultCompany();
      const adminRole = await findAdminRole(company.id);
      const other = await createUser({ companyId: company.id, permissions: [] });

      const response = await raceAgainstAdminChange({
        companyId: company.id,
        lockedWrite: (tx) => tx.userRole.create({ data: { userId: other.id, roleId: adminRole.id } }),
        operation: () => register("Fia", "fia@example.com"),
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().user.permissions).toEqual([]);
      expect(await findDefaultCompanyAdminIds()).toEqual([other.id]);
    });
  });

  describe("Empresa Padrão com administrador ativo", () => {
    it("põe o usuário na Empresa Padrão, sem cargo, sem criar empresa nem cargo, e responde 201", async () => {
      const { admin } = await createDefaultCompanyWithAdmin();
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
      expect(await findDefaultCompanyAdminIds()).toEqual([admin.id]);
    });

    it("o segundo cadastro cai na mesma empresa", async () => {
      await createDefaultCompanyWithAdmin();

      const first = await register("Ana", "ana@example.com");
      const second = await register("Bia", "bia@example.com");

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(201);
      expect(second.json().user.companyId).toBe(DEFAULT_COMPANY.id);
      expect(await prisma.company.count()).toBe(1);
      expect(await prisma.user.count({ where: { companyId: DEFAULT_COMPANY.id } })).toBe(3);
    });

    it("grava a criação na trilha da Empresa Padrão e o token abre GET /users/me com permissions []", async () => {
      await createDefaultCompanyWithAdmin();

      const response = await register("Nina", "nina@example.com", { "x-client-type": "mobile" });

      expect(response.statusCode).toBe(201);
      const userId: string = response.json().user.id;
      const audits = await findAuditLogs(DEFAULT_COMPANY.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ action: "create", entity: "User", entityId: userId, userId });
      // Sem cargo concedido, a trilha não ganha o campo `roles`.
      expect(audits[0]?.after).toEqual({
        name: "Nina",
        email: "nina@example.com",
        image: null,
        idleTimeoutMinutes: null,
      });

      const me = await app.inject({
        method: "GET",
        url: "/api/client/users/me",
        headers: { authorization: `Bearer ${response.json().token}` },
      });

      expect(me.statusCode).toBe(200);
      expect(me.json().user).toMatchObject({ id: userId, companyId: DEFAULT_COMPANY.id, permissions: [] });
    });
  });

  it("e-mail já cadastrado responde 409", async () => {
    const company = await createDefaultCompany();
    await createUser({ companyId: company.id, email: "dup@example.com" });

    const response = await register("Outra", "dup@example.com");

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ message: "E-mail já cadastrado." });
  });

  it("sem a Empresa Padrão (migration não aplicada, linha apagada) responde 503 sem criar nada", async () => {
    const response = await register("Olga", "olga@example.com");

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ message: UNAVAILABLE_MESSAGE });
    expect(response.cookies).toEqual([]);
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.company.count()).toBe(0);
    expect(await prisma.role.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("com a Empresa Padrão excluída responde 503 sem criar usuário, empresa nem cargo", async () => {
    await createDefaultCompany({ deletedAt: new Date("2030-01-01T00:00:00.000Z") });

    const response = await register("Pia", "pia@example.com");

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ message: UNAVAILABLE_MESSAGE });
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.company.count()).toBe(1);
    expect(await prisma.role.count()).toBe(1);
  });
});
