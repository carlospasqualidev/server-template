-- Empresa Padrão: a empresa em que o register põe os cadastros novos com `SINGLE_TENANT` ligada (padrão). Mesmo id e
-- nome de `DEFAULT_COMPANY` (`src/modules/session/session.defaultCompany.ts`). Só a empresa: nenhum usuário nem cargo
-- (o register single-tenant não vincula cargo; o seed de desenvolvimento cria o `Administrador` e o admin dela).
-- Idempotente: se a linha já existe (criada pelo seed, renomeada ou excluída por um administrador), fica como está.
-- Roda em todo ambiente, com a flag ligada ou não: num projeto multi-tenant fica uma empresa vazia, sem efeito.
-- Datas em UTC: as colunas são `TIMESTAMP(3)` sem fuso, e o `CURRENT_TIMESTAMP` puro gravaria no fuso da sessão.
INSERT INTO "companies" ("id", "name", "createdAt", "updatedAt")
VALUES (
  '00000000-0000-7000-8000-000000000001',
  'Empresa Padrão',
  timezone('UTC', CURRENT_TIMESTAMP),
  timezone('UTC', CURRENT_TIMESTAMP)
)
ON CONFLICT ("id") DO NOTHING;
