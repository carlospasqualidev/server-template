import { env } from "@/config/env";
import { type Prisma } from "@/generated/prisma/client";
import { hashPassword } from "@/lib/auth/password";
import { ConflictError, ServiceUnavailableError } from "@/lib/errors";
import { prisma } from "@/lib/prisma";
import { AUDIT_DESCRIPTIONS } from "@/modules/audit/audit.descriptions";
import { recordAuditService } from "@/modules/audit/services/recordAudit.service";
import { effectivePermissionsSelect, toPermissionNames } from "@/modules/permissions/permissions.select";
import { createAdminRoleService } from "@/modules/permissions/services/createAdminRole.service";
import { PERMISSION_CATALOG_LOCK_NAME } from "@/modules/permissions/services/syncPermissionCatalog.service";
import { type RegisterBody } from "@/modules/session/schemas/register.schema";
import { recordLastLoginService } from "@/modules/session/services/recordLastLogin.service";
import { DEFAULT_COMPANY } from "@/modules/session/session.defaultCompany";
import { resolveIdleTimeoutMinutesService } from "@/modules/systemConfigs/services/resolveIdleTimeoutMinutes.service";

/** Empresa do usuário novo e o cargo a vincular (`null`: entra sem cargo). */
interface RegisterMembership {
  companyId: string;
  roleId: string | null;
}

/**
 * Single-tenant: a Empresa Padrão (criada pela migration `add_default_company`), sem cargo (o administrador dela
 * concede o acesso). Excluída ou ausente (migration não aplicada, linha apagada), responde 503 sem criar nada: cair
 * numa empresa nova recriaria o multi-tenant em silêncio.
 */
async function joinDefaultCompany(tx: Prisma.TransactionClient): Promise<RegisterMembership> {
  const company = await tx.company.findFirst({
    where: { id: DEFAULT_COMPANY.id, deletedAt: null },
    select: { id: true },
  });

  if (!company) {
    throw new ServiceUnavailableError("Cadastro indisponível no momento. Fale com o administrador do sistema.");
  }

  return { companyId: company.id, roleId: null };
}

/** Multi-tenant: empresa própria, com o cargo `Administrador` dela. */
async function createOwnCompany(tx: Prisma.TransactionClient, name: string): Promise<RegisterMembership> {
  // Trava compartilhada do catálogo: uma sincronização em andamento termina antes de o `Administrador` ler as
  // permissões. Sem ela, o cargo nasceria sem a permissão que a sincronização acabou de criar (ela só a concede
  // aos cargos que já enxerga) ou falharia por FK ao vincular a que ela está apagando. Registers não se esperam.
  // `$executeRaw` porque a função devolve `void`.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${PERMISSION_CATALOG_LOCK_NAME}))`;

  const company = await tx.company.create({ data: { name: `Empresa de ${name}` }, select: { id: true } });
  const adminRole = await createAdminRoleService({ companyId: company.id }, tx);

  return { companyId: company.id, roleId: adminRole.id };
}

/**
 * Cria o usuário numa transação, com o último acesso gravado e o registro da criação na trilha de auditoria. Com
 * `env.singleTenant`, ele entra na Empresa Padrão sem cargo; sem ela, ganha empresa própria e o cargo
 * `Administrador` dela.
 */
export async function registerUserService({ name, email, password }: RegisterBody) {
  const emailInUse = await prisma.user.findUnique({ where: { email }, select: { id: true } });

  if (emailInUse) {
    throw new ConflictError("E-mail já cadastrado.");
  }

  const passwordHash = await hashPassword(password);

  const user = await prisma.$transaction(async (tx) => {
    const { companyId, roleId } = env.singleTenant ? await joinDefaultCompany(tx) : await createOwnCompany(tx, name);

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
        after: created,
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
