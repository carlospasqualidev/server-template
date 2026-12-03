import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { type Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * SQL da migration que cria a Empresa Padrão, lido do arquivo versionado (o mesmo que o `prisma migrate deploy` aplica).
 * O caminho parte deste arquivo, não do diretório de onde a suíte foi chamada. O `globalSetup` aplica as migrations,
 * mas o `resetDatabase` apaga `companies` antes de cada teste: quem precisa do estado que a migration deixa roda o SQL
 * de novo por aqui.
 */
// `path.resolve` a partir de `fileURLToPath(import.meta.url)`, e não `fileURLToPath(new URL(...))`: é a forma que o
// `security/detect-non-literal-fs-filename` reconhece como caminho fixo.
const helpersDirectory = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_COMPANY_MIGRATION_SQL = readFileSync(
  path.resolve(helpersDirectory, "../../../prisma/migrations/20261203170719_add_default_company/migration.sql"),
  "utf8",
);

/** Roda a migration da Empresa Padrão no banco temporário do teste, como o `prisma migrate deploy` faria. */
export async function applyDefaultCompanyMigration(client: Prisma.TransactionClient = prisma): Promise<void> {
  await client.$executeRawUnsafe(DEFAULT_COMPANY_MIGRATION_SQL);
}
