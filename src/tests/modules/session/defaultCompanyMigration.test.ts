import { describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { DEFAULT_COMPANY } from "@/modules/session/session.defaultCompany";
import { applyDefaultCompanyMigration } from "@/tests/helpers/defaultCompanyMigration";

/** Tudo o que não é a empresa: a migration não pode criar nenhuma destas linhas. */
async function nonCompanyRowCounts() {
  return {
    users: await prisma.user.count(),
    roles: await prisma.role.count(),
    rolePermissions: await prisma.rolePermission.count(),
    userRoles: await prisma.userRole.count(),
    systemConfigs: await prisma.systemConfig.count(),
    auditLogs: await prisma.auditLog.count(),
  };
}

const NO_ROWS = { users: 0, roles: 0, rolePermissions: 0, userRoles: 0, systemConfigs: 0, auditLogs: 0 };

function findCompanies() {
  return prisma.company.findMany({ select: { id: true, name: true, image: true, deletedAt: true } });
}

describe("migration add_default_company", () => {
  it("cria só a Empresa Padrão, com o id e o nome de DEFAULT_COMPANY, sem usuário nem cargo", async () => {
    await applyDefaultCompanyMigration();

    expect(await findCompanies()).toEqual([
      { id: DEFAULT_COMPANY.id, name: DEFAULT_COMPANY.name, image: null, deletedAt: null },
    ]);
    expect(await nonCompanyRowCounts()).toEqual(NO_ROWS);
  });

  it("grava createdAt e updatedAt em UTC mesmo com a sessão do banco em outro fuso", async () => {
    const before = Date.now();

    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'America/Sao_Paulo'");
      await applyDefaultCompanyMigration(tx);
    });

    const after = Date.now();
    const company = await prisma.company.findUniqueOrThrow({
      where: { id: DEFAULT_COMPANY.id },
      select: { createdAt: true, updatedAt: true },
    });
    for (const timestamp of [company.createdAt.getTime(), company.updatedAt.getTime()]) {
      expect(timestamp).toBeGreaterThanOrEqual(before - 1000);
      expect(timestamp).toBeLessThanOrEqual(after + 1000);
    }
  });

  it("é idempotente: rodar de novo não falha nem duplica", async () => {
    await applyDefaultCompanyMigration();
    await applyDefaultCompanyMigration();

    expect(await findCompanies()).toHaveLength(1);
    expect(await nonCompanyRowCounts()).toEqual(NO_ROWS);
  });

  it("não sobrescreve a empresa que já existe (renomeada ou excluída por um administrador)", async () => {
    const deletedAt = new Date("2030-01-01T00:00:00.000Z");
    await prisma.company.create({ data: { id: DEFAULT_COMPANY.id, name: "Minha Empresa", deletedAt } });

    await applyDefaultCompanyMigration();

    expect(await findCompanies()).toEqual([{ id: DEFAULT_COMPANY.id, name: "Minha Empresa", image: null, deletedAt }]);
  });
});
