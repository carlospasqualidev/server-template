import { type AuditAction, type AuditModule, Prisma } from "@/generated/prisma/client";
import { hashPassword } from "@/lib/auth/password";
import { prisma } from "@/lib/prisma";
import { ADMIN_ROLE, type PermissionName } from "@/modules/permissions/permission.catalog";
import { createAdminRoleService } from "@/modules/permissions/services/createAdminRole.service";
import { DEFAULT_COMPANY } from "@/modules/session/session.defaultCompany";
import { type SystemConfigKey } from "@/modules/systemConfigs/systemConfig.catalog";

export const DEFAULT_PASSWORD = "123123123";

let sequence = 0;

function nextSequence(): number {
  sequence += 1;

  return sequence;
}

interface CompanyOverrides {
  name?: string;
}

/** Empresa com o cargo de sistema `Administrador`, como o register cria. */
export async function createCompany(overrides: CompanyOverrides = {}) {
  const company = await prisma.company.create({
    data: { name: overrides.name ?? `Empresa ${nextSequence()}` },
  });

  await createAdminRoleService({ companyId: company.id });

  return company;
}

/**
 * Empresa Padrão com o id fixo (`DEFAULT_COMPANY`) e o cargo `Administrador`, como a migration mais o seed a deixam. A
 * migration roda no `globalSetup`, mas o `resetDatabase` apaga `companies` antes de cada teste: quem testa o register
 * single-tenant cria a empresa por aqui. Sem usuário: o próximo register single-tenant vira o administrador. Só o que
 * a migration cria (sem cargo): `applyDefaultCompanyMigration`.
 */
export async function createDefaultCompany(overrides: { deletedAt?: Date | null } = {}) {
  const company = await prisma.company.create({
    data: { id: DEFAULT_COMPANY.id, name: DEFAULT_COMPANY.name, deletedAt: overrides.deletedAt ?? null },
  });

  await createAdminRoleService({ companyId: company.id });

  return company;
}

/** Cargo `Administrador` da empresa (criado por `createCompany`). */
export async function findAdminRole(companyId: string) {
  return prisma.role.findUniqueOrThrow({ where: { companyId_name: { companyId, name: ADMIN_ROLE.name } } });
}

/** IDs das permissões do catálogo, na ordem dos nomes informados (o que `permissionIds` recebe). */
export async function findPermissionIds(names: readonly PermissionName[]): Promise<string[]> {
  const permissions = await Promise.all(
    names.map((name) => prisma.permission.findUniqueOrThrow({ where: { name }, select: { id: true } })),
  );

  return permissions.map((permission) => permission.id);
}

/** Nomes das permissões gravadas no cargo, em ordem alfabética. */
export async function findRolePermissionNames(roleId: string): Promise<string[]> {
  const rolePermissions = await prisma.rolePermission.findMany({
    where: { roleId },
    select: { permission: { select: { name: true } } },
  });

  return rolePermissions.map((rolePermission) => rolePermission.permission.name).toSorted();
}

interface RoleOverrides {
  description?: string | null;
  companyId?: string;
  name?: string;
  permissions?: readonly PermissionName[];
  deletedAt?: Date | null;
}

/** Cargo comum (não de sistema) com as permissões informadas. Cria uma empresa quando `companyId` não é informado. */
export async function createRole(overrides: RoleOverrides = {}) {
  const companyId = overrides.companyId ?? (await createCompany()).id;
  const permissions = await prisma.permission.findMany({
    where: { name: { in: [...(overrides.permissions ?? [])] } },
    select: { id: true },
  });

  return prisma.role.create({
    data: {
      companyId,
      name: overrides.name ?? `Cargo ${nextSequence()}`,
      description: overrides.description ?? null,
      deletedAt: overrides.deletedAt ?? null,
      rolePermissions: { createMany: { data: permissions.map((permission) => ({ permissionId: permission.id })) } },
    },
  });
}

interface UserOverrides {
  companyId?: string;
  name?: string;
  email?: string;
  password?: string;
  phone?: string | null;
  image?: string | null;
  isActive?: boolean;
  /** Tempo de inatividade próprio; ausente ou null herda o da empresa. */
  idleTimeoutMinutes?: number | null;
  /** Último login; ausente ou null = nunca acessou. */
  lastLoginAt?: Date | null;
  /** Data do cadastro; ausente = agora. */
  createdAt?: Date;
  deletedAt?: Date | null;
  /**
   * Ausente: o usuário recebe o cargo `Administrador` da empresa (catálogo inteiro). `[]`: sem cargo. Lista: um cargo
   * novo da empresa só com estas permissões.
   */
  permissions?: readonly PermissionName[];
  /** Vincula exatamente estes cargos (já criados na empresa), no lugar de `permissions`. */
  roleIds?: string[];
}

async function resolveRoleIds(companyId: string, overrides: UserOverrides): Promise<string[]> {
  if (overrides.roleIds) {
    return overrides.roleIds;
  }

  if (!overrides.permissions) {
    return [(await findAdminRole(companyId)).id];
  }

  if (overrides.permissions.length === 0) {
    return [];
  }

  return [(await createRole({ companyId, permissions: overrides.permissions })).id];
}

/** Usuário persistido com senha já hasheada. Cria uma empresa quando `companyId` não é informado. */
export async function createUser(overrides: UserOverrides = {}) {
  const companyId = overrides.companyId ?? (await createCompany()).id;
  const index = nextSequence();
  const roleIds = await resolveRoleIds(companyId, overrides);

  return prisma.user.create({
    data: {
      companyId,
      name: overrides.name ?? `Usuário ${index}`,
      email: overrides.email ?? `user${index}@example.com`,
      password: await hashPassword(overrides.password ?? DEFAULT_PASSWORD),
      phone: overrides.phone ?? null,
      image: overrides.image ?? null,
      isActive: overrides.isActive ?? true,
      idleTimeoutMinutes: overrides.idleTimeoutMinutes ?? null,
      lastLoginAt: overrides.lastLoginAt ?? null,
      ...(overrides.createdAt && { createdAt: overrides.createdAt }),
      deletedAt: overrides.deletedAt ?? null,
      userRoles: { createMany: { data: roleIds.map((roleId) => ({ roleId })) } },
    },
  });
}

interface SystemConfigOverrides {
  companyId: string;
  key: SystemConfigKey;
  /** Gravado como está, sem passar pela validação da rota (para simular valor antigo ou inválido). */
  value: string;
}

/** Valor de configuração gravado pela empresa. */
export async function createSystemConfig({ companyId, key, value }: SystemConfigOverrides) {
  return prisma.systemConfig.create({ data: { companyId, key, value } });
}

interface AuditLogOverrides {
  companyId: string;
  module?: AuditModule;
  entity?: string;
  entityId?: string | null;
  action?: AuditAction;
  description?: string | null;
  changedFields?: string[];
  before?: Prisma.InputJsonObject | null;
  after?: Prisma.InputJsonObject | null;
  /** Autor; ausente ou null = ação do sistema. */
  userId?: string | null;
  requestId?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  createdAt?: Date;
  /** Ausente ou null = ainda não anonimizado pela retenção. */
  anonymizedAt?: Date | null;
}

/** Registro da trilha gravado direto (sem passar por uma mutação), para semear listagem, filtro e detalhe. */
export async function createAuditLog(overrides: AuditLogOverrides) {
  return prisma.auditLog.create({
    data: {
      companyId: overrides.companyId,
      module: overrides.module ?? "USERS",
      entity: overrides.entity ?? "User",
      entityId: overrides.entityId ?? null,
      action: overrides.action ?? "update",
      description: overrides.description ?? null,
      changedFields: overrides.changedFields ?? [],
      before: overrides.before ?? Prisma.DbNull,
      after: overrides.after ?? Prisma.DbNull,
      userId: overrides.userId ?? null,
      requestId: overrides.requestId ?? null,
      ip: overrides.ip ?? null,
      userAgent: overrides.userAgent ?? null,
      anonymizedAt: overrides.anonymizedAt ?? null,
      ...(overrides.createdAt && { createdAt: overrides.createdAt }),
    },
  });
}

/** Registros da trilha da empresa, na ordem em que foram gravados (o id é uuid v7, crescente). */
export async function findAuditLogs(companyId: string) {
  return prisma.auditLog.findMany({ where: { companyId }, orderBy: { id: "asc" } });
}
