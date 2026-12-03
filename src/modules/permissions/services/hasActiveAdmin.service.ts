import { type Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { activeAdminsWhere } from "@/modules/permissions/services/isLastActiveAdmin.service";

interface HasActiveAdminInput {
  companyId: string;
}

/**
 * `true` quando a empresa tem ao menos um administrador ativo (mesma regra de `isLastActiveAdminService`). Quem decide
 * dar o cargo `Administrador` por não haver nenhum chama isto dentro da transação, depois de
 * `lockCompanyAdminsService({ companyId }, tx)` e com o mesmo `tx`: sem a trava, duas requisições simultâneas veem a
 * empresa sem administrador e as duas o recebem.
 */
export async function hasActiveAdminService(
  { companyId }: HasActiveAdminInput,
  client: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  const admin = await client.user.findFirst({ where: activeAdminsWhere(companyId), select: { id: true } });

  return admin !== null;
}
