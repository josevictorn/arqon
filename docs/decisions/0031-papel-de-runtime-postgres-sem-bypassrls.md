# ADR-0031: Separar o papel de migrations (owner) do papel de runtime do PostgreSQL, sem `SUPERUSER`/`BYPASSRLS`

- **Status:** Aceito
- **Data:** 2026-11-28
- **Decisores:** José Victor
- **Tasks relacionadas:** T3.05a, T3.05c, T4.03, T8.01, T8.06
- **Docs afetados:** [`docs/architecture/06-security-tenancy-casl.md`](../architecture/06-security-tenancy-casl.md), [`docs/architecture/10-testing.md`](../architecture/10-testing.md), `src/shared/infra/AGENTS.md`, `README.md` (Troubleshooting), `.env.example`, `docker-compose.yml`

## Contexto

O [ADR-0017](./0017-isolamento-multi-tenant-rls.md) põe o PostgreSQL RLS como camada 3 do isolamento multi-tenant. O `docker-compose.yml` sobe o PostgreSQL com `POSTGRES_USER=postgres`, e o `.env.example` aponta o `DATABASE_URL` para esse mesmo papel.

O papel criado por `POSTGRES_USER` é **superusuário**. No PostgreSQL, um superusuário (ou qualquer papel com `BYPASSRLS`) **ignora todas as policies**, até com `FORCE ROW LEVEL SECURITY`. O `FORCE` só alcança o *dono* da tabela quando ele não é superusuário. Se a API usar esse papel, a camada 3 não protege nada, e a suíte cross-tenant da T8.06 passa por acaso.

Os workers internos (Outbox Relay, crons globais) já têm um caminho previsto no ADR-0017: `set_config('app.current_tenant_id', 'SYSTEM_BYPASS', true)`, que a policy aceita. Eles não precisam de um papel privilegiado.

## Opções consideradas

### Opção A — Dois papéis: owner/migrations + runtime `NOSUPERUSER NOBYPASSRLS`
- **Owner** (o `postgres` atual): dono do schema e das tabelas. Só o `prisma migrate` usa esse papel, via `DATABASE_MIGRATION_URL`.
- **Runtime** (`${APP_SLUG}_app`, `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`): a API, os workers e os testes usam esse papel via `DATABASE_URL`. Ele recebe só `USAGE` no schema e DML (`SELECT/INSERT/UPDATE/DELETE`) nas tabelas, com `ALTER DEFAULT PRIVILEGES` para as tabelas futuras.
- Um script de init em `docker/postgres/` cria o papel a partir das envs (`APP_DB_USER`/`APP_DB_PASSWORD`). Ele só roda com volume vazio, então `pnpm infra:reset` passa a ser obrigatório uma vez.
- ✅ A camada 3 funciona de verdade. A API não consegue fazer DDL, `ALTER POLICY` nem `DISABLE ROW LEVEL SECURITY`.
- ✅ É o mesmo modelo de produção (RDS, Cloud SQL, Neon): a migration roda num job separado com credencial de owner.
- ❌ Passam a existir duas URLs e duas credenciais por ambiente, e as migrations precisam de `GRANT` (coberto pelo `ALTER DEFAULT PRIVILEGES`).
- ❌ Os testes de integração criam schemas (`CREATE SCHEMA test_<worker>_<uuid>`) e rodam migrations. Isso exige a URL de owner no setup e a de runtime nos testes.

### Opção B — Um papel só, sem superusuário (dono das tabelas, `NOBYPASSRLS`)
- ✅ Uma URL só.
- ✅ Com `FORCE ROW LEVEL SECURITY`, o dono também é barrado pelas policies.
- ❌ O papel da aplicação pode fazer DDL: `ALTER TABLE … DISABLE ROW LEVEL SECURITY`, `DROP POLICY`, `TRUNCATE`. Um bug ou uma injeção de SQL derruba a camada 3.
- ❌ Fica longe do que se faz em produção, e o boilerplate ensinaria o padrão errado.

### Opção C — Manter o superusuário e confiar nas camadas 1 e 2
- ✅ Nada muda.
- ❌ Contradiz o ADR-0017: a camada 3 vira decorativa, e o teste da T8.06 deixa de provar alguma coisa.

## Decisão

**Opção A**, aprovada por José Victor em 2026-11-28. É a única opção que faz o RLS do ADR-0017 valer contra erro de código e contra o próprio papel da aplicação, e reproduz o modelo de credenciais de produção. Workers internos continuam usando `SYSTEM_BYPASS` via `set_config` (ADR-0017), nunca um papel com `BYPASSRLS`.

Como foi implementado (T3.05a):
- **Papel de runtime:** `POSTGRES_APP_USER`, que por padrão é `${APP_SLUG}_app` (no `.env.example`, `arqon_app`, renomeado pelo `pnpm init:project`). A senha fica em `POSTGRES_APP_PASSWORD`. Localmente é um default de desenvolvimento (`app`), como o `POSTGRES_PASSWORD`, porque precisa estar igual dentro do `DATABASE_URL`. Em produção, a senha vem do provisionamento do ambiente.
- **URLs:** `DATABASE_URL` é o runtime (API, workers, testes). `DATABASE_MIGRATION_URL` é o owner (só o `prisma.config.ts` e o setup de schema dos testes).
- **Privilégios:**
  - O init script (`docker/postgres/init-app-role.sh`) cria o papel `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION` e dá `USAGE` em `public`.
  - O mesmo script roda `ALTER DEFAULT PRIVILEGES FOR ROLE <owner>` sem `IN SCHEMA`, o que vale para todos os schemas do banco. Ele dá DML em tabelas e `USAGE, SELECT` em sequências.
  - Por isso **as migrations não fazem `GRANT`** nem citam o nome do papel, que muda por projeto. Toda tabela criada pelo owner já nasce acessível ao runtime, inclusive nos schemas `test_*`. Esses schemas recebem `GRANT USAGE` do setup de teste.
- Em produção, o provisionamento do banco (fora do compose) precisa aplicar o mesmo papel e os mesmos `ALTER DEFAULT PRIVILEGES` antes do primeiro `pnpm db:deploy`.

## Consequências

- **Positivas:**
  - O RLS é testável de verdade: um teste de integração garante `rolsuper = false` e `rolbypassrls = false` para o papel de runtime.
  - Menor privilégio: a API não altera o schema.
- **Negativas / trade-offs aceitos:**
  - É preciso `pnpm infra:reset` uma vez para o init script criar o papel (fica avisado no README, em Troubleshooting).
  - O `.env`, o CI e a produção precisam de duas URLs.
- **Ações decorrentes:**
  - T3.05a: init script, envs, `prisma.config.ts` usando `DATABASE_MIGRATION_URL`, teste de `rolsuper`/`rolbypassrls` e teste de RLS com a policy do ADR-0017.
  - `scripts/init-project.ts`: nenhuma mudança de código. O slug no nome do papel e nas URLs já é trocado porque `.env.example` e `docker-compose.yml` estão em `RENAME_TARGETS`, e o teste cobre isso.
  - Atualizar `06-security-tenancy-casl.md` e `src/shared/infra/AGENTS.md`.

## Regras para a IA

1. A aplicação (API, workers, testes de comportamento) conecta só via `DATABASE_URL`, com o papel de runtime. `DATABASE_MIGRATION_URL` é usado só por `prisma migrate` e pelo setup de schema dos testes.
2. Nenhum papel usado em runtime tem `SUPERUSER` ou `BYPASSRLS`. Bypass de tenant é sempre `set_config('app.current_tenant_id', 'SYSTEM_BYPASS', true)`.
3. Migrations rodam sempre como o owner (o dono dos `ALTER DEFAULT PRIVILEGES`) e não fazem `GRANT` ao papel de runtime nem citam o nome dele. O runtime nunca recebe `GRANT ALL`, DDL nem posse de tabelas.
4. Não desligue nem afrouxe o teste de integração que garante `rolsuper = false, rolbypassrls = false`.
