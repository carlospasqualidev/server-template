import { env } from "@/config/env";
import { type Prisma } from "@/generated/prisma/client";
import { hashPassword } from "@/lib/auth/password";
import { ConflictError, ServiceUnavailableError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import { AUDIT_DESCRIPTIONS } from "@/modules/audit/audit.descriptions";
import { recordAuditService } from "@/modules/audit/services/recordAudit.service";
import { ADMIN_ROLE } from "@/modules/permissions/permission.catalog";
import { effectivePermissionsSelect, toPermissionNames } from "@/modules/permissions/permissions.select";
import { createAdminRoleService } from "@/modules/permissions/services/createAdminRole.service";
import { hasActiveAdminService } from "@/modules/permissions/services/hasActiveAdmin.service";
import { lockCompanyAdminsService } from "@/modules/permissions/services/lockCompanyAdmins.service";
import { PERMISSION_CATALOG_LOCK_NAME } from "@/modules/permissions/services/syncPermissionCatalog.service";
import { type RegisterBody } from "@/modules/session/schemas/register.schema";
import { recordLastLoginService } from "@/modules/session/services/recordLastLogin.service";
import { DEFAULT_COMPANY } from "@/modules/session/session.defaultCompany";
import { resolveIdleTimeoutMinutesService } from "@/modules/systemConfigs/services/resolveIdleTimeoutMinutes.service";
import { toUserRolesAuditSnapshot } from "@/modules/users/users.audit";

/** Empresa do usuário novo e o cargo a vincular (`null`: entra sem cargo). */
interface RegisterMembership {
  companyId: string;
  roleId: string | null;
  /**
   * `true` quando o cadastro recebe o `Administrador` de uma empresa que já existia (single-tenant sem administrador
   * ativo): a concessão vai para a trilha, como em `PUT /users/:userId/roles`. Na empresa própria do multi-tenant o
   * cargo nasce com ela e a trilha segue como antes.
   */
  auditsAdminGrant: boolean;
}

/**
 * Trava compartilhada do catálogo, primeiro comando da transação de quem pode criar o `Administrador`: uma
 * sincronização em andamento termina antes de o cargo ler as permissões. Sem ela, o cargo nasceria sem a permissão
 * que a sincronização acabou de criar (ela só a concede aos cargos que já enxerga) ou falharia por FK ao vincular a
 * que ela está apagando. Registers não se esperam por ela. `$executeRaw` porque a função devolve `void`.
 */
async function lockPermissionCatalogShared(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${PERMISSION_CATALOG_LOCK_NAME}))`;
}

/**
 * Cargo `Administrador` da empresa; criado com o catálogo inteiro quando ela ainda não tem (a Empresa Padrão da
 * migration).
 */
async function findOrCreateAdminRole(tx: Prisma.TransactionClient, companyId: string): Promise<string> {
  const adminRole =
    (await tx.role.findUnique({
      where: { companyId_name: { companyId, name: ADMIN_ROLE.name } },
      select: { id: true },
    })) ?? (await createAdminRoleService({ companyId }, tx));

  return adminRole.id;
}

/**
 * Single-tenant: a Empresa Padrão (criada pela migration `add_default_company`). Sem administrador ativo, quem se
 * cadastra vira o `Administrador` dela (o cargo é criado se faltar); com um, entra sem cargo e o administrador concede
 * o acesso. A trava dos administradores da empresa vem antes da leitura: dois cadastros simultâneos se enfileiram e
 * o segundo já vê o primeiro como administrador. Excluída ou ausente (migration não aplicada, linha apagada),
 * responde 503 sem criar nada: cair numa empresa nova recriaria o multi-tenant em silêncio.
 */
async function joinDefaultCompany(tx: Prisma.TransactionClient): Promise<RegisterMembership> {
  await lockPermissionCatalogShared(tx);
  await lockCompanyAdminsService({ companyId: DEFAULT_COMPANY.id }, tx);

  const company = await tx.company.findFirst({
    where: { id: DEFAULT_COMPANY.id, deletedAt: null },
    select: { id: true },
  });

  if (!company) {
    throw new ServiceUnavailableError("Cadastro indisponível no momento. Fale com o administrador do sistema.");
  }

  if (await hasActiveAdminService({ companyId: company.id }, tx)) {
    return { companyId: company.id, roleId: null, auditsAdminGrant: false };
  }

  return { companyId: company.id, roleId: await findOrCreateAdminRole(tx, company.id), auditsAdminGrant: true };
}

/** Multi-tenant: empresa própria, com o cargo `Administrador` dela. */
async function createOwnCompany(tx: Prisma.TransactionClient, name: string): Promise<RegisterMembership> {
  await lockPermissionCatalogShared(tx);

  const company = await tx.company.create({ data: { name: `Empresa de ${name}` }, select: { id: true } });
  const adminRole = await createAdminRoleService({ companyId: company.id }, tx);

  return { companyId: company.id, roleId: adminRole.id, auditsAdminGrant: false };
}

/**
 * Cria o usuário numa transação, com o último acesso gravado e o registro da criação na trilha de auditoria. Com
 * `env.singleTenant`, ele entra na Empresa Padrão (como `Administrador` se ela não tem nenhum ativo, senão sem cargo);
 * sem ela, ganha empresa própria e o cargo `Administrador` dela.
 */
export async function registerUserService({ name, email, password }: RegisterBody) {
  const emailInUse = await prisma.user.findUnique({ where: { email }, select: { id: true } });

  if (emailInUse) {
    throw new ConflictError("E-mail já cadastrado.");
  }

  const passwordHash = await hashPassword(password);

  const user = await prisma.$transaction(async (tx) => {
    const { companyId, roleId, auditsAdminGrant } = env.singleTenant
      ? await joinDefaultCompany(tx)
      : await createOwnCompany(tx, name);

    const created = await tx.user.create({
      data: {
        companyId,
        name,
        email,
        password: passwordHash,
        ...(roleId && { userRoles: { create: { roleId } } }),
      },
      select: {
        id: true,
        name: true,
        email: true,
        image: true,
        companyId: true,
        idleTimeoutMinutes: true,
        userRoles: effectivePermissionsSelect({ companyId }),
      },
    });

    // O register abre a sessão: conta como o primeiro acesso, pelo mesmo caminho do login (sem tocar o `updatedAt`).
    await recordLastLoginService({ companyId, userId: created.id }, tx);

    // Autor = o próprio usuário: a rota é pública, a sessão só nasce com a resposta.
    await recordAuditService(
      {
        companyId,
        module: "USERS",
        entity: "User",
        entityId: created.id,
        action: "create",
        description: AUDIT_DESCRIPTIONS.User.registered(created.name),
        after: auditsAdminGrant ? { ...created, ...toUserRolesAuditSnapshot([ADMIN_ROLE.name]) } : created,
        userId: created.id,
      },
      tx,
    );

    return created;
  });

  const { userRoles, companyId, idleTimeoutMinutes: userIdleTimeoutMinutes, ...summary } = user;

  return {
    ...summary,
    companyId,
    permissions: toPermissionNames(userRoles),
    idleTimeoutMinutes: await resolveIdleTimeoutMinutesService({ companyId, userIdleTimeoutMinutes }),
  };
}
