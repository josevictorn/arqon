# test — estratégia e utilitários de teste (regras locais)

## Níveis (Vitest + SWC, um `project` cada)
| Nível | Arquivo | Alvo | Infra |
|---|---|---|---|
| unit | `src/**/*.spec.ts` (+ `test/architecture`, `test/infra`, `test/scripts`) | domínio, commands, queries, subscribers | nenhuma, 100% em memória |
| int | `src/**/*.int-spec.ts` | repositórios Prisma/Mongo, projectors, UoW, Outbox | `pnpm infra:up` |
| e2e | `test/**/*.e2e-spec.ts` | controllers + fluxo CQRS com o `AppModule` real via `app.inject()` | `pnpm infra:up` |

## Onde fica cada coisa
- `test/setup-{unit,int,e2e}.ts`: setup por nível. **int:** cada arquivo ganha um schema PostgreSQL migrado (`test_<worker>_<uuid>`, `test/support/postgres.ts`) e o `DATABASE_URL` (papel de runtime) aponta para ele; leia-o nos hooks, nunca no topo do módulo. Fixture que precisa furar RLS usa `withOwnerClient(getTestSchema().migrationUrl, …)`. Idem MongoDB (T3.06, `test/support/mongo.ts`): database `test_<worker>_<uuid>` por arquivo no `MONGODB_URI`, removido (`dropDatabase`) no final; inspecione com `withMongoClient` + `getTestMongoDatabase().name`. Idem Redis (T3.07, `test/support/redis.ts`): namespace `test:<worker>:<uuid>:` por arquivo no `REDIS_KEY_NAMESPACE` (chave física = namespace + `${APP_SLUG}:` + chave), limpo por `SCAN` + `UNLINK` no final, nunca `FLUSHALL`/`FLUSHDB`; inspecione chaves físicas com `withRedisClient` / `scanPhysicalKeys` + `getTestRedisNamespace()`. **e2e (T3.09):** por enquanto só o namespace Redis por arquivo (PostgreSQL/MongoDB por arquivo chegam na T3.11). Boot que falha de propósito: `moduleRef.close()` relança o erro do `init()`, então feche o `MongoReadService` à mão.
- `test/support/`: `createHttpTestApp()` (e2e com o mesmo setup HTTP do `main.ts`) e rotas fake (`http-fixtures.module.ts`), para não criar rota de teste em `src/`. Para trocar um provider (ex.: um `HealthIndicator` apontando para uma porta fechada), use `createHttpTestApp(imports, { configure: (builder) => builder.overrideProvider(X).useValue(…) })`. Hook Fastify depois dos de produção: `configureApp` (ex.: `setTenantFromTestHeader`, que faz o papel do `TenantContextGuard` da T5.06 pelo header `x-organization-id`; `fixedOrganizationRpm(n)` para a `OrganizationRateLimitPolicy`). Resiliência (T3.10): `FakeProviderAdapter` (`@Resilient("test.fake-provider")`, sem retry, abre o circuito com 1 falha) atrás de `GET __fixtures__/resilience/charge/:outcome` (`fail` | `ok`). Linhas de log: `createHttpTestApp(imports, { logDestination: capture.stream })` + `LogCapture` (`log-capture.ts`), com `LOG_LEVEL` via `vi.stubEnv` (o default é `silent`) e `await LogCapture.settle()` após o `inject`. Envs de log diferentes = arquivos diferentes: o `nestjs-pino` guarda um logger por grafo de módulos.
- Tracing (T3.08b): `OTEL_SDK_DISABLED=true` é default em int/e2e. Só `test/tracing.e2e-spec.ts` liga o SDK em memória: `import "@/test/support/tracing-test-sdk";` como **primeira** linha (efeito colateral, que o Biome não reordena), depois `finishedSpans()` / `spanExporter.reset()`. Ele também registra um `LoggerProvider` em memória (T3.08d): com `vi.stubEnv("OTEL_SDK_DISABLED", "false")` + `vi.stubEnv("OTEL_LOGS_EXPORTER", "otlp")` antes de subir o app, as linhas do `ROOT_LOGGER` chegam em `finishedLogRecords()` (zere com `logRecordExporter.reset()`). Use `app.listen(0, "127.0.0.1")` + `fetch`: `inject()` não passa pelo `http` e não gera o span raiz.
- `test/fakes/`: Fake Gateways (`FakePaymentGateway`, `FakeStorage`, `FakeEventBus`).
- `test/factories/`: builders de entidades e read models (dados com `@faker-js/faker`).
- Importe utilitários de `test/` pelo alias `@/test/*` (ex.: `@/test/factories/...`). **Não** use `@test/*`: o `noUndeclaredDependencies` do Biome lê `@test/x` como pacote npm com escopo e quebra o lint.
- Unit usa repositórios in-memory (`InMemoryWriteRepositories` / `InMemoryReadRepositories`), nunca Prisma/Mongo.
- `test/architecture/`: prova das regras do `arch:check` (fixtures violam de propósito).
- `test/infra/`: guardas de configuração (CI, compose, AGENTS.md).
- `test/scripts/`: roda os `scripts/*.ts` reais com `node` numa cópia do repo em `os.tmpdir()` (nunca na working tree).
  O `bootstrap-env.spec.ts` compila `src/` com o SWC do projeto em `os.tmpdir()` e roda o `main.js` real (pacotes via `NODE_PATH`); o `instrumentation-preload.spec.ts` faz o mesmo com `node --require ./instrumentation.js`.
- `test/setup-{int,e2e}.ts`: `NODE_ENV=test` e `LOG_LEVEL=silent` como defaults, depois `.env` e `.env.example` (sem sobrescrever o ambiente). Unit não lê `.env`: use `vi.stubEnv`.

## Obrigatórios
- **Anti-vazamento cross-tenant:** todo repositório/query de dado de tenant tem teste que cria dados em 2 organizações e prova que A não lê nem altera B (int, com RLS ativo).
- **Idempotência:** todo projector/consumer tem teste que entrega o mesmo evento 2x (e fora de ordem por `aggregateVersion`) e prova efeito único (ADR-0008).
- Use case: teste os ramos `left` (erro de domínio) e `right`.

## Referência
`src/shared/infra/http/health/health.controller.spec.ts` (unit + DI via SWC) · `test/health.e2e-spec.ts` (e2e) · [10-testing.md](../docs/architecture/10-testing.md).
