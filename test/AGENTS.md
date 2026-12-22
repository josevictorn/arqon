# test — estratégia e utilitários de teste (regras locais)

## Níveis (Vitest + SWC, um `project` cada)
| Nível | Arquivo | Alvo | Infra |
|---|---|---|---|
| unit | `src/**/*.spec.ts` (+ `test/{architecture,factories,fakes,infra,scripts,support}`) | domínio, commands, queries, subscribers | nenhuma, 100% em memória |
| int | `src/**/*.int-spec.ts` | repositórios Prisma/Mongo, projectors, UoW, Outbox | `pnpm infra:up` |
| e2e | `test/**/*.e2e-spec.ts` | controllers + fluxo CQRS com o `AppModule` real via `app.inject()` | `pnpm infra:up` |

## Onde fica cada coisa
- `test/setup-{unit,int,e2e}.ts`: setup por nível. **int e e2e** chamam `isolateTestFile()` (`support/isolate-test-file.ts`): cada **arquivo** ganha um schema PostgreSQL migrado (`test_<worker>_<uuid>`, `support/postgres.ts`; `DATABASE_URL` = papel de runtime, RLS ativo), um database MongoDB (`support/mongo.ts`) e um namespace Redis `test:<worker>:<uuid>:` (`support/redis.ts`; chave física = namespace + `${APP_SLUG}:` + chave), removidos no final (Redis por `SCAN` + `UNLINK`, nunca `FLUSHALL`/`FLUSHDB`). Leia as envs nos hooks, nunca no topo do módulo. Fixture que fura RLS: `withOwnerClient(getTestSchema().migrationUrl, …)`; inspeção: `withMongoClient` + `getTestMongoDatabase()`, `withRedisClient`/`scanPhysicalKeys` + `getTestRedisNamespace()`. **Nunca importe `mongodb` no topo de `support/`**: o setup carrega antes do SDK do `tracing.e2e-spec.ts` e o span some. Boot que falha de propósito: `moduleRef.close()` relança o erro do `init()`, feche o `MongoReadService` à mão. Os 3 setups semeiam o `faker` pelo nome do teste (`support/faker-seed.ts`).
- `test/support/`: e2e sobe o app com `createTestApp({ imports?, overrides?, configure?, configureApp?, logDestination? })` → `{ app, inject, close }`, no `beforeAll` (mesmo setup HTTP do `main.ts`; `AppModule` importado dentro da função). Trocar provider: `overrides: [{ provide: CacheGateway, useValue: fake }]` ou `configure: (builder) => …`. `createHttpTestApp` é legado (wrapper). Rotas fake só em `http-fixtures.module.ts`, nunca em `src/`. Hook Fastify depois dos de produção: `configureApp` (ex.: `setTenantFromTestHeader`, que faz o papel do `TenantContextGuard` da T5.06 pelo header `x-organization-id`; `fixedOrganizationRpm(n)` para a `OrganizationRateLimitPolicy`). Resiliência (T3.10): `FakeProviderAdapter` (`@Resilient("test.fake-provider")`, sem retry, abre o circuito com 1 falha) atrás de `GET __fixtures__/resilience/charge/:outcome` (`fail` | `ok`). Linhas de log: `createTestApp({ logDestination: capture.stream })` + `LogCapture` (`log-capture.ts`), com `LOG_LEVEL` via `vi.stubEnv` (o default é `silent`) e `await LogCapture.settle()` após o `inject`. Envs de log diferentes = arquivos diferentes: o `nestjs-pino` guarda um logger por grafo de módulos.
- Tracing (T3.08b): `OTEL_SDK_DISABLED=true` é default em int/e2e. Só `test/tracing.e2e-spec.ts` liga o SDK em memória: `import "@/test/support/tracing-test-sdk";` como **primeira** linha (efeito colateral, que o Biome não reordena), depois `finishedSpans()` / `spanExporter.reset()`. Ele também registra um `LoggerProvider` em memória (T3.08d): com `vi.stubEnv("OTEL_SDK_DISABLED", "false")` + `vi.stubEnv("OTEL_LOGS_EXPORTER", "otlp")` antes de subir o app, as linhas do `ROOT_LOGGER` chegam em `finishedLogRecords()` (zere com `logRecordExporter.reset()`). Use `app.listen(0, "127.0.0.1")` + `fetch`: `inject()` não passa pelo `http` e não gera o span raiz.
- `test/fakes/`: `FakeUnitOfWork` (semântica do ADR-0030; `publishedEvents`; rollback dos repositórios em `repositories`/`enlist`; dispatcher próprio por teste, ADR-0025), `FakeCacheGateway` / `FakeDistributedLock` (relógio `ManualClock`) e `FakeRequestContext` (`.inactive()`). **Todo fake tem suíte de contrato** em `test/contracts/` rodada contra ele (unit, `test/fakes/*.spec.ts`) e contra o adapter real (`*.int-spec.ts`); comportamento novo entra na suíte, não só no fake.
- `test/factories/`: `makeX(overrides?)` com `faker` (dados determinísticos pela seed do teste; ids com `fakeUuidV7()`), exemplo em `test-widget.factory.ts`. Repositório in-memory estende `InMemoryRepository` / `TenantScopedInMemoryRepository` (`support/in-memory-repository.ts`, busca de tenant **exige** `organizationId`).
- Importe utilitários de `test/` pelo alias `@/test/*` (ex.: `@/test/factories/...`). **Não** use `@test/*`: o `noUndeclaredDependencies` do Biome lê `@test/x` como pacote npm com escopo e quebra o lint.
- `test/architecture/`: prova das regras do `arch:check` (fixtures violam de propósito).
- `test/infra/`: guardas de configuração (CI, compose, AGENTS.md).
- `test/scripts/`: roda os `scripts/*.ts` reais com `node` numa cópia do repo em `os.tmpdir()` (nunca na working tree).
  O `bootstrap-env.spec.ts` compila `src/` com o SWC do projeto em `os.tmpdir()` e roda o `main.js` real (pacotes via `NODE_PATH`); o `instrumentation-preload.spec.ts` faz o mesmo com `node --require ./instrumentation.js`.
- `test/setup-{int,e2e}.ts`: `NODE_ENV=test` e `LOG_LEVEL=silent` como defaults, depois `.env` e `.env.example` (sem sobrescrever). Unit não lê `.env`: use `vi.stubEnv`.

## Obrigatórios
- **Anti-vazamento cross-tenant:** todo repositório/query de dado de tenant tem teste que cria dados em 2 organizações e prova que A não lê nem altera B (int, com RLS ativo).
- **Idempotência:** todo projector/consumer tem teste que entrega o mesmo evento 2x (e fora de ordem por `aggregateVersion`) e prova efeito único (ADR-0008).
- Use case: teste os ramos `left` (erro de domínio) e `right`.

## Referência
`src/shared/infra/http/health/health.controller.spec.ts` (unit + DI via SWC) · `test/health.e2e-spec.ts` (e2e) · `test/isolation-{a,b}.e2e-spec.ts` (prova do isolamento) · [10-testing.md](../docs/architecture/10-testing.md).
