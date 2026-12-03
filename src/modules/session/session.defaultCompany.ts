/**
 * Empresa criada pela migration `add_default_company` (só a empresa: sem usuário nem cargo), reaproveitada pelo seed
 * (`prisma/seed.ts`), que lhe dá o cargo `Administrador` e o admin de desenvolvimento. Com `SINGLE_TENANT` ligada
 * (`env.singleTenant`), o register põe todo cadastro novo nela (o primeiro sem administrador ativo vira
 * `Administrador`, os demais entram sem cargo), em vez de criar uma empresa para cada um. O id é fixo para a
 * migration, o seed e o register acharem a mesma linha: mudar o id ou o nome aqui exige migration nova.
 */
export const DEFAULT_COMPANY = {
  id: "00000000-0000-7000-8000-000000000001",
  name: "Empresa Padrão",
} as const;
