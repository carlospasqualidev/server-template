# Server Template

API REST em Fastify 5 + Prisma 7 + Zod 4, com sessão por cookie HTTP-only na web e por `Authorization: Bearer` no app nativo, upload para S3, OpenAPI gerado dos schemas e suíte de integração contra um Postgres descartável. É o backend dos templates irmãos `frontend-template` (web) e `app-template` (mobile).

As regras para quem desenvolve (humano ou agente) estão em [`CLAUDE.md`](CLAUDE.md), que vale para toda tarefa, e nos guias de [`docs/`](docs) que ele aponta (Guias de referência): convenções por assunto, testes, Definition of Done e guardrails; o detalhe de área do próprio `CLAUDE.md` (segurança e HTTP, banco e desempenho, estrutura e ambiente) fica em [`docs/claude/`](docs/claude). Este README cobre stack, como rodar e a estrutura.

## Stack

- Node 26 (ESM), TypeScript strict
- Fastify 5 com `fastify-type-provider-zod`: um schema Zod por endpoint gera validação, tipos, serialização e OpenAPI
- Prisma 7 sobre PostgreSQL (driver adapter `pg`)
- Sessão: JWT em cookie HTTP-only (`token`) para a web, ou em `Authorization: Bearer` para o app nativo, bcrypt para senha, rate limit no login e na troca da própria senha
- Upload: streaming para AWS S3 (`@aws-sdk/lib-storage`)
- Logs: pino (pretty em dev, JSON em produção)
- Testes: Vitest em dois projetos, unit (sem banco, em paralelo) e integração (`app.inject()` contra um Postgres local, num banco temporário por execução)
- Qualidade: ESLint (camadas, imports, segurança), Prettier, Husky + lint-staged, GitHub Actions

## Requisitos

- Node 26 LTS, >= 26.13 (`.nvmrc`)
- pnpm (versão fixada em `packageManager`; se o comando `pnpm` não existir, rode `corepack enable`; o Node 26 não traz o corepack, então instale-o antes com `npm i -g corepack`)
- Docker (para o Postgres do `docker-compose.yml`) ou um PostgreSQL acessível
- Bucket S3 só se for usar upload; sem as variáveis `AWS_*` a rota responde 503

## Começando

```bash
pnpm install                # instala e gera o client do Prisma (postinstall)
cp .env.example .env       # ajuste JWT_SECRET e DATABASE_URL se necessário
pnpm run db:up              # Postgres em docker (cria server_template)
pnpm run db:deploy          # aplica as migrations (cria a Empresa Padrão)
pnpm run db:seed            # só em dev: catálogo de permissões + admin@admin.com / 123123123 (Administrador)
pnpm run dev                # http://localhost:8080
```

- API: `http://localhost:8080/api`, com as rotas do frontend web em `/api/client/...` (ex.: `POST /api/client/session/login`)
- Swagger UI: `http://localhost:8080/docs` (JSON em `/docs/json`)
- Health: `GET /health` (processo) e `GET /health/ready` (processo + banco)

Se a porta 5432 já estiver ocupada na sua máquina: `POSTGRES_PORT=5433 pnpm run db:up` (no PowerShell: `$env:POSTGRES_PORT="5433"; pnpm run db:up`) e troque a porta em `DATABASE_URL`. A suíte de testes usa o mesmo servidor do `DATABASE_URL` do `.env`, num banco temporário próprio.

## Scripts

| Script                              | O que faz                                                                                                             |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `pnpm run dev`                      | API com `tsx` em watch (`.env` carregado pelo Node)                                                                   |
| `pnpm run build`                    | Compila para `dist/` (`tsc` + `tsc-alias`)                                                                            |
| `pnpm start`                        | Roda `dist/server.js`                                                                                                 |
| `pnpm run lint`                     | ESLint                                                                                                                |
| `pnpm run format`                   | Prettier (escrita)                                                                                                    |
| `pnpm run format:check`             | Prettier (só confere)                                                                                                 |
| `pnpm run typecheck`                | `tsc --noEmit`                                                                                                        |
| `pnpm test` / `pnpm run test:watch` | Vitest (precisa do Postgres no ar)                                                                                    |
| `pnpm run test:related`             | Só os testes afetados pelas mudanças não commitadas                                                                   |
| `pnpm run check`                    | Lint + format:check + typecheck + test                                                                                |
| `pnpm run db:up` / `db:down`        | Sobe / derruba o Postgres do compose                                                                                  |
| `pnpm run db:migrate -- --name x`   | Cria e aplica uma migration (dev)                                                                                     |
| `pnpm run db:deploy`                | Aplica migrations pendentes (CI / produção)                                                                           |
| `pnpm run db:seed`                  | Sincroniza as permissões e popula os dados de dev                                                                     |
| `pnpm run db:generate`              | Gera o client do Prisma em `src/generated`                                                                            |
| `pnpm run db:studio`                | Prisma Studio                                                                                                         |
| `pnpm run openapi:export`           | Grava o contrato em `docs/openapi.json`                                                                               |
| `pnpm run db:ca:update`             | Baixa o pacote global de CAs do RDS e regrava `src/lib/database/rdsCaBundle.ts` (rodar quando a AWS publicar CA nova) |
| `pnpm run audit:retention`          | Roda uma vez a retenção da trilha de auditoria                                                                        |
| `pnpm run clean`                    | Remove `dist/`, `coverage/` e o client gerado                                                                         |

## Variáveis de ambiente

Validadas com Zod em `src/config/env.ts` na subida. Obrigatória ausente derruba a API com mensagem clara.

| Variável                                                                                   | Obrigatória | Padrão                                        |
| ------------------------------------------------------------------------------------------ | ----------- | --------------------------------------------- |
| `DATABASE_URL` (remoto: sem parâmetros de SSL; a API valida o certificado com a CA da AWS) | sim         |                                               |
| `JWT_SECRET` (mín. 16 caracteres)                                                          | sim         |                                               |
| `PORT`                                                                                     | não         | `8080`                                        |
| `NODE_ENV` (`development` / `test` / `production`)                                         | não         | `development`                                 |
| `PROJECT_NAME`                                                                             | não         | `Server`                                      |
| `PROJECT_ENVIRONMENT` (`app_environment` dos eventos e erros no PostHog)                   | não         | valor de `NODE_ENV`                           |
| `LOG_LEVEL`                                                                                | não         | `debug` em dev, `info` em produção            |
| `SESSION_TTL_HOURS`                                                                        | não         | `12`                                          |
| `CORS_ORIGINS` (lista separada por vírgula; `*` é recusado)                                | não         | `http://localhost:5173,http://localhost:4173` |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET`, `AWS_BUCKET_REGION`         | não         | sem as quatro, upload responde 503            |
| `AUDIT_RETENTION_ENABLED` (`true` / `false`: retenção diária da auditoria)                 | não         | `true` (sempre desligada em teste)            |
| `SINGLE_TENANT` (`true` / `false`: register entra na Empresa Padrão)                       | não         | `true` (desligada em teste)                   |
| `POSTHOG_API_KEY` (chave de projeto do PostHog, `phc_...`)                                 | não         | sem chave, o analytics fica desligado         |
| `POSTHOG_HOST` (URL da região, ex.: `https://eu.i.posthog.com`)                            | não         | sem host, o analytics fica desligado          |

Em produção o cookie de sessão é enviado com `Secure`; use HTTPS.

**Empresa única (`SINGLE_TENANT`).** Ligada (padrão), quem se cadastra entra na "Empresa Padrão". **O primeiro cadastro numa empresa sem administrador ativo vira o `Administrador` dela** (com o catálogo inteiro); os seguintes entram **sem cargo** (`permissions: []`) e o administrador concede o acesso pelos cargos (em desenvolvimento, o admin do seed, `admin@admin.com`, já é esse administrador). Em produção, **crie a primeira conta antes de publicar o cadastro**: quem se cadastrar primeiro vira administrador. A Empresa Padrão é criada pela migration `add_default_company` (só a empresa, sem usuário nem cargo; idempotente). A linha nasce em todo ambiente, com a flag ligada ou não: num projeto multi-tenant (`SINGLE_TENANT=false`) fica uma empresa vazia, sem efeito. Basta o `pnpm run db:deploy` de sempre, também em produção; sem ela (migrations não aplicadas, ou empresa excluída), o register responde 503. **Não rode o seed em produção**: ele cria `admin@admin.com` com a senha `123123123`. Com `SINGLE_TENANT=false`, cada cadastro cria a própria empresa e vira o `Administrador` dela. **Projeto que já tem dados:** ligar a flag só muda os cadastros novos, que passam a cair todos na Empresa Padrão; as empresas e os usuários existentes ficam onde estão (nada é migrado, juntado nem apagado). Num projeto que já roda multi-tenant, defina `SINGLE_TENANT=false` antes de atualizar.

## Analytics (PostHog)

O back envia ao PostHog o que acontece no servidor (hoje, a execução da retenção da auditoria e os erros 500), com o mesmo vocabulário e a mesma pessoa que o front e o app usam. O código está em `src/lib/analytics/`.

### Como ligar num projeto novo

1. Crie um projeto no PostHog (o template usa a região EU) e copie a chave de projeto (`phc_...`) e o host da região.
2. Preencha `POSTHOG_API_KEY` e `POSTHOG_HOST` (exemplo: `https://eu.i.posthog.com`) no ambiente de produção. Só as duas do back: as do front (`VITE_*`) e as do app (`EXPO_PUBLIC_*`) ficam nos READMEs deles. Nunca coloque a chave real no repositório.
3. Suba com `NODE_ENV=production`.

O analytics só liga com as três condições juntas: `NODE_ENV=production`, chave e host. Sem chave, sem host ou fora de produção, o SDK não inicializa (sem rede e sem log) e a API sobe normalmente: é o comportamento esperado, não um defeito. A exceção é a chave sem o host em produção: fica inerte e registra um `warn` único (`POSTHOG_API_KEY sem POSTHOG_HOST: analytics desligado`). Chave e host ficam só em `src/config/env.ts` (`env.posthog`) e `.env.example`. `PROJECT_ENVIRONMENT` e `SINGLE_TENANT` estão descritas na tabela acima e não mudam aqui.

### O que já vem pronto

- **Propriedades globais em todo evento e exception:** `app_environment` (`PROJECT_ENVIRONMENT`), `app_platform` (sempre `"server"`), `app_name` (`PROJECT_NAME`) e `app_version` (`version` do `package.json`), registradas uma vez na criação do cliente; mais `is_internal` em cada captura e `company_id` quando há usuário na requisição.
- **Quem age na requisição:** `requireSession` grava o usuário, a empresa e o `is_internal` no contexto da requisição. Rota protegida que captura algo sai com o `id` do usuário como `distinct_id` (o mesmo que o front e o app usam no `identify`).
- **Evento `job_executed`:** a retenção da trilha de auditoria emite um por execução que trabalhou (inclusive a interrompida pelo tempo limite); não emite quando outra instância já a executava (`skipped`) nem quando falha. Vale para o agendamento do servidor e para `pnpm run audit:retention`. Sai sem pessoa e sem `company_id`, com `is_internal: true`.
- **Exception do erro 500:** o ramo final do `errorHandler` reporta o erro (ver abaixo).
- **Envio na saída:** ao encerrar (servidor ou script), a fila é drenada por até 3 segundos antes de o banco ser desconectado.

O vocabulário `ANALYTICS_EVENTS` tem quatro nomes: `user_signed_in`, `user_signed_out`, `user_registered` e `job_executed`. Os três primeiros são do front e do app; **o back emite só o `job_executed`**. Não há identify no login nem `user_signed_in`/`user_registered` vindos do servidor: login e register são rotas públicas, sem usuário no contexto, e hoje não emitem nada. Não procure esses eventos do back no painel.

### Como adicionar um evento

1. Acrescente a constante em `ANALYTICS_EVENTS` (`src/lib/analytics/analyticsConvention.ts`). O nome do evento (`AnalyticsEventName`) deriva dela. O arquivo é o mesmo nos três templates: a mudança precisa ir igual para o front e o app.
2. Chame `captureServerEvent` de `@/lib/analytics/analyticsIdentity`:

   ```ts
   import { ANALYTICS_EVENTS } from "@/lib/analytics/analyticsConvention";
   import { captureServerEvent } from "@/lib/analytics/analyticsIdentity";

   captureServerEvent(ANALYTICS_EVENTS.JOB_EXECUTED, { isInternal: true });
   ```

   Sem `await`: a função não lança nem devolve promessa; falha de envio vira `warn` no log. O evento sai com as propriedades globais, `company_id` e `is_internal`; propriedade própria por evento não existe hoje, e acrescentá-la é mudança no wrapper (`analyticsClient.ts`), não no ponto de chamada.

3. Em requisição protegida (`requireSession`), o evento sai com a pessoa: `distinct_id` é o `id` do usuário, `company_id` vai como propriedade do evento e também como propriedade da pessoa (`$set`), e `is_internal` vem do e-mail. Em job ou rota pública não há pessoa: o evento sai com um UUID novo por evento e `processPersonProfile: false` (nunca um identificador fixo, que juntaria tudo numa pessoa só), `company_id` some e `isInternal` é o que você passar (padrão `false`; o job passa `true`).

Não chame `analytics.capture` nem o SDK `posthog-node` direto: o ator, o `is_internal` e o `$set` só são preenchidos por `captureServerEvent`, e o filtro de chave proibida e a inércia (desligado, sem rede) ficam no wrapper por baixo dele. Chamando por fora, cada ponto de captura passa a montar a identidade sozinho e o evento pode sair com a pessoa errada ou sem `is_internal`.

### Exception do erro 500

Só o 500 genérico (erro que não é `AppError`) é reportado, e só em produção com o analytics ligado. O que sai: o nome e o código do erro (a mensagem original **não** sai), os frames da pilha (`at ...`), `request_id`, método, URL com o `search` mascarado, o `id` do usuário, `company_id` e `is_internal`. Nada de corpo, cookie ou cabeçalho. Não são reportados `AppError`, validação (400), 404, os erros do Prisma já traduzidos (`P2002`, `P2003`, `P2025`), o erro de serialização da resposta nem o cliente que desconectou (socket destruído). Rota pública com 500 (login, register) sai anônima: sem pessoa e com `is_internal: false`. Detalhe em [`docs/claude/seguranca-e-http.md`](docs/claude/seguranca-e-http.md).

### O que não fazer

- **Nunca** mande estas chaves em propriedade de evento: `password`, `token`, `authorization`, `cpf`, `cnpj`, `email` (`FORBIDDEN_PROPERTY_KEYS`). Hoje a barreira real é `captureServerEvent` não aceitar propriedades; o tipo `AnalyticsCapture` (recusa a chave proibida em compilação) é o contrato a adotar quando propriedade por evento for acrescentada ao wrapper. Já o `sanitizeProperties` descarta a chave proibida em qualquer caixa (`Email`, `TOKEN`) e a de valor `undefined` antes do envio: o tipo não barra a chave com valor `undefined`, então não dependa só do compilador.
- O identificador da pessoa é o `id` do usuário no banco, nunca o e-mail.
- Gravação de sessão (session replay) não existe no SDK de servidor: o item vale só para o front e o app.
- Mais regras de PII (o que nunca vai a log, a erro ou ao PostHog): `CLAUDE.md`, seção LGPD e dados pessoais.

### Filtro de tráfego interno (`is_internal`)

A propriedade `is_internal` é `true` para quem tem e-mail `@adasoftwarehouse.com` (sem diferenciar maiúsculas) e para o job (`isInternal: true`); fora isso é `false`. Ela é propriedade do **evento**, nunca da pessoa (na pessoa vai só `company_id`). Isso é a primeira camada. A segunda, não contar esse tráfego nos relatórios, é **configuração no projeto PostHog**, não código:

1. Abra as configurações do projeto no PostHog e procure o filtro de tráfego interno e de teste (o nome e o lugar do menu mudam entre versões; confira na sua tela).
2. Acrescente a condição: propriedade de evento `is_internal` igual a `true`, para excluir esses eventos dos relatórios.
3. Confirme num relatório que um evento com `is_internal = true` deixou de ser contado.

### Canal de erro: `ERROR_LOG_URL` saiu

O reporte de erro do back passou para o PostHog (exception do 500, acima) e a variável `ERROR_LOG_URL` saiu do canal de erro e do `.env.example`. O `src/config/env.ts` só a declara como opcional para avisar quem migra: com ela ainda definida, a instância sobe e registra **um `warn` na subida**, dizendo que o canal saiu e o PostHog assumiu. Quem migra um projeto que usava a variável: remova `ERROR_LOG_URL` do ambiente e preencha `POSTHOG_API_KEY` e `POSTHOG_HOST`; até as duas novas estarem preenchidas, **o 500 não é reportado**.

### Como verificar

1. Com um projeto PostHog de teste (nunca o de produção), exporte `NODE_ENV=production`, `POSTHOG_API_KEY` e `POSTHOG_HOST` no terminal (PowerShell: `$env:NODE_ENV="production"`; a variável do terminal vale mais que a do `.env`).
2. Rode `pnpm run audit:retention`. **Atenção:** ele executa a retenção de verdade, e anonimiza e apaga a trilha vencida de forma irreversível; use o banco local de desenvolvimento. O script emite `job_executed` e drena a fila no `finally`.
3. No PostHog, abra **Live events** e confira o `job_executed` com `app_platform = server` e `is_internal = true`.

A prova ponta a ponta (o mesmo usuário aparecendo a partir do front, do back e do app, o efeito do `$set` e o agrupamento da exception) é do card ADA-1.11 e não é afirmada aqui.

## Rotas atuais

Prefixo `/api/client`. Rotas protegidas exigem o cookie `token` (web) ou o cabeçalho `Authorization: Bearer <token>` (app nativo; com os dois, vale o cabeçalho); as que têm permissão respondem 403 sem ela.

| Método   | Rota                                     | Protegida | Permissão                                             | Descrição                                                                                                                                                                           |
| -------- | ---------------------------------------- | --------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST`   | `/session/login`                         | não       |                                                       | Autentica e grava o cookie (com `X-Client-Type: mobile`, devolve o `token` no corpo, sem cookie)                                                                                    |
| `POST`   | `/session/register`                      | não       |                                                       | Cria o usuário na Empresa Padrão, como Administrador se ela não tem nenhum ativo, senão sem cargo (`SINGLE_TENANT=false`: empresa própria e cargo Administrador), e inicia a sessão |
| `POST`   | `/session/logout`                        | não       |                                                       | Limpa o cookie (o token Bearer não é revogado: o app o descarta)                                                                                                                    |
| `GET`    | `/users/me`                              | sim       |                                                       | Usuário da sessão, com `permissions` e `idleTimeoutMinutes`                                                                                                                         |
| `GET`    | `/users/me/profile`                      | sim       |                                                       | Perfil gravado do próprio usuário (tempo de inatividade próprio, não o resolvido)                                                                                                   |
| `PATCH`  | `/users/me`                              | sim       |                                                       | Edita o próprio perfil (nome, telefone, foto, tempo de inatividade)                                                                                                                 |
| `PUT`    | `/users/me/password`                     | sim       |                                                       | Troca a própria senha, com a senha atual (mesmo limite de tentativas do login)                                                                                                      |
| `GET`    | `/users`                                 | sim       | `backoffice.users.read`                               | Lista paginada com cargos e o último acesso (filtros: `search`, `isActive`, `roleId`, `createdFrom` e `createdTo`)                                                                  |
| `GET`    | `/users/:userId`                         | sim       | `backoffice.users.read`                               | Busca por id (mesma empresa), com cargos e último acesso                                                                                                                            |
| `POST`   | `/users`                                 | sim       | `backoffice.users.create`                             | Cria usuário na empresa                                                                                                                                                             |
| `PATCH`  | `/users/:userId`                         | sim       | `backoffice.users.update`                             | Atualização parcial                                                                                                                                                                 |
| `DELETE` | `/users/:userId`                         | sim       | `backoffice.users.delete`                             | Exclusão lógica                                                                                                                                                                     |
| `PUT`    | `/users/:userId/roles`                   | sim       | `backoffice.users.update`                             | Define os cargos do usuário                                                                                                                                                         |
| `GET`    | `/roles/permissions`                     | sim       | `backoffice.roles.read`                               | Catálogo de permissões agrupado (módulo → grupo → permissões)                                                                                                                       |
| `GET`    | `/roles`                                 | sim       | `backoffice.roles.read`                               | Lista paginada de cargos (`page`, `pageSize`, `orderBy`, `order`, `search`)                                                                                                         |
| `GET`    | `/roles/:roleId`                         | sim       | `backoffice.roles.read`                               | Cargo com as permissões                                                                                                                                                             |
| `POST`   | `/roles`                                 | sim       | `backoffice.roles.create`                             | Cria cargo                                                                                                                                                                          |
| `POST`   | `/roles/:roleId/copy`                    | sim       | `backoffice.roles.create`                             | Copia cargo (permissões e descrição, sem usuários)                                                                                                                                  |
| `PUT`    | `/roles/:roleId`                         | sim       | `backoffice.roles.update`                             | Edita nome, descrição e o conjunto de permissões                                                                                                                                    |
| `DELETE` | `/roles/:roleId`                         | sim       | `backoffice.roles.delete`                             | Exclusão lógica (cargo sem usuários)                                                                                                                                                |
| `GET`    | `/roles/:roleId/users`                   | sim       | `backoffice.roles.read` e `backoffice.users.read`     | Usuários do cargo, paginado                                                                                                                                                         |
| `PUT`    | `/roles/:roleId/users`                   | sim       | `backoffice.roles.update` e `backoffice.users.update` | Define os usuários do cargo                                                                                                                                                         |
| `GET`    | `/system-configs`                        | sim       | `backoffice.systemConfigs.read`                       | Configurações da empresa (catálogo inteiro, valor gravado ou padrão)                                                                                                                |
| `PATCH`  | `/system-configs`                        | sim       | `backoffice.systemConfigs.update`                     | Grava configurações em lote (`{ items: [{ key, value }] }`), tudo ou nada                                                                                                           |
| `GET`    | `/audit-logs`                            | sim       | `backoffice.audit.read`                               | Trilha de auditoria paginada (filtros, período, busca por conteúdo, ordenação)                                                                                                      |
| `GET`    | `/audit-logs/options`                    | sim       | `backoffice.audit.read`                               | Módulos, ações e entidades da trilha, com rótulo pt-BR                                                                                                                              |
| `GET`    | `/audit-logs/entities/:entity/:entityId` | sim       | `backoffice.audit.read`                               | Linha do tempo de um registro (usuário, cargo, configuração), paginada, com o de→para legível de cada evento                                                                        |
| `GET`    | `/audit-logs/:auditLogId`                | sim       | `backoffice.audit.read`                               | Registro da trilha com antes, depois, autor e o de→para legível (`fieldChanges`)                                                                                                    |
| `POST`   | `/upload/file`                           | sim       |                                                       | Envia um arquivo (campo `file`) para o S3                                                                                                                                           |

Formato de erro: `{ message, details?, issues? }`. Erro de validação traz `issues: [{ path, message }]`. O contrato completo, gerado dos schemas, fica em [`docs/openapi.json`](docs/openapi.json).

## Permissões

Controle de acesso por cargo: o catálogo de permissões (`src/modules/permissions/permission.catalog.ts`) é global; os cargos são de cada empresa. Toda empresa nasce com o cargo `Administrador`, que tem o catálogo inteiro. As permissões efetivas do usuário (união dos seus cargos) vêm em `user.permissions` no login, no register e em `/users/me`, e são relidas do banco a cada requisição. O catálogo chega ao banco por uma sincronização idempotente que roda na subida do servidor (antes de aceitar requisição), no `pnpm run db:seed` e no reset dos testes; várias instâncias subindo juntas se revezam por uma trava no banco. Em produção ela exige o schema em dia: rode `pnpm exec prisma migrate deploy` antes de subir a versão nova, ou a subida falha com `Falha ao sincronizar o catálogo de permissões`. Com `SINGLE_TENANT=false`, o register espera uma sincronização em andamento antes de criar o `Administrador` da empresa nova, para ele nascer com o catálogo completo.

Os cargos são geridos pelas rotas `/roles`: cada cargo recebe permissões do catálogo (qualquer escrita de um grupo inclui a leitura do mesmo grupo) e usuários. O cargo `Administrador` não é editado, excluído nem copiado; a empresa nunca fica sem um administrador ativo; ninguém altera os próprios cargos; e ninguém concede a um cargo, ou atribui a alguém, permissão que não possui (o `Administrador` só é dado ou tirado por outro administrador). Regras, passo a passo para uma permissão nova e a gestão de cargos: [`docs/conventions.md`](docs/conventions.md#permissões-e-cargos).

## Sessão e timeout de inatividade

Login, register e `GET /users/me` devolvem `user = { id, name, email, image, permissions, idleTimeoutMinutes }`. `idleTimeoutMinutes` chega já resolvido: o tempo do cadastro do usuário (`POST /users` e `PATCH /users/:userId` aceitam de 1 a 480, ou `null` para herdar; o próprio usuário, em `PATCH /users/me`, só até o da empresa), senão a configuração `security.idleTimeoutMinutes` da empresa, senão 20. Quem encerra a sessão por inatividade é o cliente; o servidor não impõe o tempo (o cookie ou o token vale até `SESSION_TTL_HOURS`).

O mesmo JWT chega ao cliente de dois jeitos. A web não manda nada de especial: login e register gravam o cookie HTTP-only e respondem `{ success, user }`, sem o token. O app nativo manda o cabeçalho `X-Client-Type: mobile` (único valor aceito; outro responde 400): a resposta traz também `token`, e o cookie não é gravado, para a credencial ficar só no armazenamento seguro do aparelho (o pote de cookies do sistema guardaria uma cópia fora dele, que ainda abriria a sessão depois do logout). O app envia o token em `Authorization: Bearer <token>`; com o cabeçalho e o cookie na mesma requisição, vale o cabeçalho. Não há refresh nem revogação: o token vale até `SESSION_TTL_HOURS`, e no logout o app o apaga. Rate limit, registro `login` na auditoria e `lastLoginAt` são iguais nos dois modos.

## Usuários

O usuário do CRUD (`/users`) traz, além do cadastro, os cargos que valem (`roles: [{ id, name }]`, por nome) e o último acesso (`lastLoginAt`, `null` para quem nunca acessou), gravado a cada abertura de sessão (login bem-sucedido ou register) junto do registro de auditoria, sem mexer no `updatedAt`, que reflete só edição de cadastro. Não há campo de status: ativo ou bloqueado é `isActive`. A lista filtra por cargo (`roleId=<id>,<id>`, qualquer um deles) e por período de cadastro (`createdFrom`/`createdTo`, ISO 8601 UTC, inclusivos), e ordena por último acesso, com quem nunca acessou no fim, ou por status (`orderBy=isActive`: no `asc` os bloqueados vêm antes dos ativos).

Qualquer usuário logado, sem permissão de administrar usuários, lê o próprio perfil em `GET /users/me/profile` (os valores gravados: ali o tempo de inatividade é o próprio, `null` quando herda o da empresa, e não o resolvido da sessão), edita-o em `PATCH /users/me` (nome, telefone, foto `https` e tempo de inatividade até o da empresa; e-mail, status e cargos não mudam por aqui) e troca a própria senha em `PUT /users/me/password`, informando a senha atual (se a senha mudar por outro caminho no meio da troca, responde 409 e nada é gravado). As duas mudanças entram na trilha de auditoria com o próprio usuário como autor (a senha só como campo alterado, sem valor). A troca de senha não encerra as sessões abertas: sem tabela de sessões, o cookie ou o token já emitido vale até expirar (`SESSION_TTL_HOURS`). Contrato completo: [`docs/conventions.md`](docs/conventions.md#contrato-com-os-clientes-frontend-web-e-app).

## Configurações de sistema

Cada empresa ajusta as configurações numa tela única. As definições (rótulo, tipo, padrão e regra de validação) ficam no código, em `src/modules/systemConfigs/systemConfig.catalog.ts`; o banco guarda só os valores que a empresa gravou, e o que não foi gravado vale o padrão. `value` trafega sempre como texto. A gravação é em lote e atômica: um item inválido responde 400 e nada é gravado. Chaves iniciais: `app.name`, `app.supportEmail`, `security.idleTimeoutMinutes` (padrão 20, de 1 a 480), `audit.anonymizeAfterMonths` (padrão 12, de 1 a 120), `audit.deleteAfterMonths` (padrão 60, de 2 a 240, sempre maior que o anterior) e `notifications.email`. Como acrescentar uma chave: [`docs/conventions.md`](docs/conventions.md#configurações-de-sistema).

## Trilha de auditoria

Toda mudança relevante numa empresa (usuários, cargos, vínculos entre eles, configurações), todo login e toda exportação ficam registrados com autor, os valores antes e depois e uma frase que nomeia o registro (`Editou o usuário "Maria Alves".`), gravados na mesma transação da mudança: se ela falha, nada é registrado. Quem tem `backoffice.audit.read` consulta a trilha da própria empresa em `/audit-logs`, com filtros por módulo, entidade, ação, autor, registro e período, detalhe, busca por conteúdo, que acha um evento por qualquer valor gravado (um e-mail, um nome antigo), e a linha do tempo de um registro (`/audit-logs/entities/User/<id>`: tudo o que aconteceu com ele). O detalhe e a linha do tempo trazem o que mudou em português, pronto para exibir: `Nome: Maria → Maria Alves`, `Ativo: Sim → Não`, com datas, números e vazios formatados pelo servidor (rótulos de campo por entidade, no catálogo do módulo). A trilha guarda dado pessoal (nome, e-mail, telefone e foto do usuário) por decisão do projeto, com finalidade de segurança e prestação de contas, e por prazo: cada empresa define nas configurações quando o evento é anonimizado (padrão 12 meses: some o autor, o IP, o user-agent e os dados pessoais, e a frase perde o nome, mas continua se sabendo o que mudou) e quando é apagado (padrão 60 meses). Nunca guarda senha, hash ou valor de configuração secreta; o nome do autor vem do cadastro. IP e user-agent da requisição são gravados, mas não saem pela API. Rota de exportação nova grava a exportação com formato e filtros. Como instrumentar uma mutação ou uma exportação: [`docs/conventions.md`](docs/conventions.md#trilha-de-auditoria).

A retenção roda todo dia às 03:00 UTC dentro do próprio servidor (toda instância agenda; uma trava no banco deixa uma só trabalhar) e, sob demanda, por `pnpm run audit:retention` (na imagem de produção, `node dist/scripts/runAuditRetention.js`), para quem prefere um cron externo com `AUDIT_RETENTION_ENABLED=false`. Cada execução trabalha por até 55 minutos e para entre dois lotes; a seguinte continua de onde ela parou. No encerramento do servidor, a execução em curso termina o lote antes de o banco ser desconectado. Pedido de eliminação de um titular: `anonymizeAuditForUserService({ companyId, userId })` anonimiza na hora os eventos em que ele é autor ou alvo (sem rota; ver [`docs/conventions.md`](docs/conventions.md#trilha-de-auditoria)).

> **Adotando o template num projeto que já tem histórico de auditoria?** A retenção vem ligada por padrão, e a primeira execução anonimiza os eventos com mais de 12 meses e apaga os com mais de 60 (ou pelos prazos que cada empresa tiver gravado), de forma **irreversível**. Suba com `AUDIT_RETENTION_ENABLED=false`, ajuste os prazos nas configurações de cada empresa (`audit.anonymizeAfterMonths` e `audit.deleteAfterMonths`) e só então ligue a retenção.

A busca usa índices trigram do Postgres: a migration `20260929234145_audit_logs_content_search` instala a extensão `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS`). Ela vem no Postgres oficial e é confiável desde o 13 (o dono do banco a instala sem superusuário); num Postgres gerenciado, confirme que ela está liberada antes do `migrate deploy`.

## Estrutura

```
src/
  app.ts            monta a aplicação (plugins, Zod, error handler, rotas)
  server.ts         sincroniza o catálogo de permissões, agenda a retenção da auditoria, listen + graceful shutdown
  routes.ts         /api → /client → módulos (grupo protegido por requireSession)
  config/           env (Zod), constants, cors, logger, swagger
  hooks/            requireSession, requirePermission
  lib/              prisma, database (CA dos bancos RDS), errors, http (paginação/respostas), validation, auth, audit (contexto, antes/depois, corte da retenção), jobs (agendamento diário), storage, format
  modules/
    health/         liveness e readiness
    session/        login, register, logout
    users/          CRUD de referência (paginação, busca, allowlist de ordenação, tenant, soft delete)
    upload/         arquivo → S3
    permissions/    catálogo de permissões, sincronização, cargo Administrador, permissões efetivas
    roles/          gestão de cargos: catálogo agrupado, CRUD, cópia, usuários do cargo
    systemConfigs/  configurações por empresa: catálogo no código, leitura, gravação em lote, timeout de inatividade
    audit/          trilha de auditoria: gravação nas mutações e exportações, frases, lista com busca, detalhe, opções e retenção
  scripts/          linha de comando compilada com a app (retenção da auditoria sob demanda)
  tests/            suíte unit e de integração (helpers, factories, setup do banco)
prisma/             schema, migrations, seed
docs/openapi.json   contrato exportado
```

Cada módulo segue `routes → controllers → services → prisma`, com um arquivo por endpoint em `schemas/`, `controllers/` e `services/`. O passo a passo para criar um endpoint novo está em [`docs/conventions.md`](docs/conventions.md#anatomia-de-um-endpoint--checklist-para-criar-um-novo).

## Testes

A suíte tem dois projetos do Vitest. Os testes de integração (`*.test.ts`) sobem a aplicação com `app.inject()` (sem porta) e falam com um banco temporário `temporary-int-<carimbo>-<aleatório>`, criado e migrado pelo `globalSetup` e apagado no fim da execução, verde ou vermelha; cada teste começa com as tabelas de negócio vazias e o catálogo de permissões em dia, e o S3 é mockado. Os unit (`*.unit.test.ts`) não tocam banco e rodam em paralelo. `pnpm run test:related` roda só os testes afetados pelas mudanças não commitadas. Detalhes em [`docs/testing-guide.md`](docs/testing-guide.md).

```bash
pnpm run db:up
pnpm test
```

O servidor vem do `DATABASE_URL` do `.env` (mesmo servidor e credenciais), então basta o `.env` estar certo para `pnpm test` e o hook de `pre-push` funcionarem. Para outro servidor, `TEST_DATABASE_URL=postgresql://... pnpm test` (é o que o CI faz); o nome do banco da URL é ignorado.

Só Postgres local: host fora de `localhost`, `127.0.0.1` e `::1` faz a suíte recusar rodar, sem flag de escape. A regra (`isLocalDatabaseUrl`, em `src/lib/database/databaseConnection.ts`) é a mesma que decide o TLS da API: ver **TLS do banco** em "Docker e produção". Um `.env` apontando para um banco remoto é ignorado com aviso, e a suíte usa `localhost:5432`. Cada execução tem seu banco, então duas `pnpm test` simultâneas (outro worktree, o e2e do frontend) não colidem; bancos `temporary-int-*` com mais de 6 h, de execuções interrompidas, são apagados na próxima.

## Atualizar dependências

O `pnpm-workspace.yaml` define `minimumReleaseAge: 10080`: o pnpm não instala versão publicada há menos de 7 dias (trava de supply chain). Patch urgente de segurança libera só a versão exata em `minimumReleaseAgeExclude` (por exemplo `pacote@1.2.3`), no mesmo `pnpm-workspace.yaml`; remova a linha depois de 7 dias.

## Docker e produção

- `Dockerfile` multi-stage: compila em `node:26-slim`; a imagem padrão (`docker build .`, estágio `runtime`) roda `dist/server.js` só com dependências de produção, sem o CLI do Prisma, o TypeScript nem outra ferramenta de build. Por isso ela não roda migration.
- Migrations rodam no pipeline, antes de subir a nova versão, por uma de duas vias:
  - a imagem de migração do mesmo commit (estágio `migrate`: o de build, com o CLI do Prisma, o schema e as migrations), que roda `prisma migrate deploy` e sai:
    ```bash
    docker build --target migrate -t server-template-migrate .
    docker run --rm -e DATABASE_URL="postgresql://..." server-template-migrate
    ```
  - ou o runner do CI, no checkout do repositório: `pnpm install --frozen-lockfile` e `pnpm exec prisma migrate deploy`, com `DATABASE_URL` no ambiente.
- **TLS do banco.** Banco local (`localhost`, `127.0.0.1`, `::1`) conecta sem TLS; qualquer outro host conecta sempre com TLS validado pela CA da AWS (RDS) embutida em `src/lib/database/rdsCaBundle.ts` (`pnpm run db:ca:update` a atualiza). A `DATABASE_URL` remota não pode ter parâmetros de SSL (`ssl`, `sslmode`, `sslrootcert`, `sslcert`, `sslkey`, `sslpassword`, `sslnegotiation`, `uselibpqcompat`): na URL eles ganhariam da validação do código, e a subida é recusada com erro. Casos que **não conectam**, todos falhando na subida com erro claro, nunca em silêncio:
  - **Banco remoto fora do RDS** (Heroku Postgres, Neon, proxy): a CA da AWS não o valida. Trocar o pacote de CA é decisão do dono do projeto, com aval (ver [`docs/guardrails.md`](docs/guardrails.md) e **Banco de dados** em [`docs/claude/seguranca-e-http.md`](docs/claude/seguranca-e-http.md#banco-de-dados)); a regra de TLS validado não muda.
  - **Postgres local alcançado por um nome que não é local** (`host.docker.internal`, o serviço `postgres` do compose, socket unix): a API exige TLS. Use `localhost`.
  - **Túnel SSH para o RDS por `localhost`:** a API não liga TLS e o RDS recusa (`rds.force_ssl=1`). Conecte direto no endpoint do RDS.
  - **URL que não se interpreta ou sem host** (espaço no host, host vazio com `?host=`, `postgresql:///banco`): a subida recusa, porque o driver tentaria de novo por conta própria e leria os parâmetros sem a checagem acima. Caractere especial na senha vai codificado (`%23` para `#`, `%40` para `@`).
- **Limitação conhecida das migrations:** o CLI do Prisma (`migrate deploy`, `migrate status`) conecta com TLS, mas não valida o certificado (ignora `verify-full` e `sslrootcert`). A API, o `db:seed` e o `audit:retention` validam, porque usam o client de `src/lib/prisma.ts`.
- A Empresa Padrão do register single-tenant (`SINGLE_TENANT`, ligada por padrão) vem dessas migrations (`add_default_company`); não há passo de seed em produção. Depois do primeiro deploy, **antes de publicar o endereço**, cadastre a conta de quem vai administrar (`POST /api/client/session/register` ou a tela de cadastro): o primeiro cadastro numa empresa sem administrador ativo vira o `Administrador`; os seguintes entram sem cargo. **Não rode `pnpm run db:seed` em produção**: o seed é de desenvolvimento e cria `admin@admin.com` com senha conhecida.
- A subida depende das migrations: antes do `listen` o servidor sincroniza o catálogo de permissões (na própria imagem de runtime, sem passo à parte) e, se falhar, encerra com erro. O usuário do banco precisa poder criar a extensão `pg_trgm` (ver **Trilha de auditoria**).
- O runtime instala com `--omit=dev --omit=optional` (o motivo está no `Dockerfile`). Dependência nova que traga o binário nativo como opcional (o `sharp`, por exemplo) fica sem ele nessa imagem: suba o container e confira antes do deploy.
- Health checks para o orquestrador: `/health` (liveness) e `/health/ready` (readiness).
- Retenção da trilha de auditoria: agendada pelo próprio servidor (03:00 UTC). Com cron externo, desligue-a (`AUDIT_RETENTION_ENABLED=false`) e rode na mesma imagem `node dist/scripts/runAuditRetention.js` (mesmas variáveis do servidor; sai com código 1 se falhar).
- O processo encerra com `SIGTERM` fechando conexões (graceful shutdown); uma retenção em curso termina o lote atual antes (até 5 s).

## Swagger

1. Abra `http://localhost:8080/docs`.
2. Em **Session**, execute `POST /api/client/session/login` com `admin@admin.com` / `123123123`.
3. O cookie fica no navegador; as rotas de **Users** e **Upload** passam a funcionar na mesma aba.
4. Para testar como o app nativo: faça o login com o cabeçalho `x-client-type` = `mobile`, copie o `token` da resposta e cole em **Authorize → bearerAuth**.
