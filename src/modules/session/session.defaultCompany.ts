/**
 * Empresa criada pelo seed (`prisma/seed.ts`). Com `SINGLE_TENANT` ligada (`env.singleTenant`), o register põe todo
 * cadastro novo nela, sem cargo, em vez de criar uma empresa para cada um. O id é fixo para o seed e o register
 * acharem a mesma linha.
 */
export const DEFAULT_COMPANY = {
  id: "00000000-0000-7000-8000-000000000001",
  name: "Empresa Padrão",
} as const;
