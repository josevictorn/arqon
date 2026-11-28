# src/shared/infra — plataforma (regras locais)

Infra transversal: config, HTTP, persistência, observabilidade. Módulos consomem por DI; nunca colocam regra de negócio aqui.

## Config (T3.01)
- Toda env passa pelo schema Zod de `config/env.schema.ts` e é lida via `EnvService.get()`. Proibido `process.env` fora de `config/`. Env nova = schema + `.env.example` + teste em `config/load-env.spec.ts`.

## HTTP (T3.02 · T3.04 · ADR-0029)
- `main.ts` e os e2e sobem o app pelos mesmos `createFastifyAdapter()` + `configureHttpApp()` (`http/bootstrap/`). Configuração HTTP nova entra aí, nunca só no `main.ts`. Fastify com `logger: false` (o log é a canonical line da T3.08a). Helmet com CSP padrão: não afrouxe globalmente.
- Todo erro HTTP sai pelo `GlobalDomainExceptionFilter` em Problem Details (RFC 9457, `application/problem+json`). Nunca monte corpo de erro à mão nem use `@Res()` para responder erro.
- Controller converte `Either` com `unwrapOrThrow(result)` e devolve o DTO de sucesso, nunca o `Either`. `DomainErrorHttpException` estende `Error` de propósito (exceção da fronteira, não `DomainError`); só o `unwrapOrThrow` a cria.
- O corpo nunca tem `stack`, `cause`, `args` nem a mensagem de exceção não-`DomainError`. `5xx` é sempre `COMMON.INTERNAL_ERROR` com `detail` genérico.
- Código de erro de plataforma (`5xx`, `405`, `413`, `415`...) fica em `http/errors/http-platform-errors.ts`, nunca como `DomainError`. `detail` vem do `ErrorMessageTranslator`, implementado por `NestI18nErrorMessageTranslator` (`i18n/`). O filtro não loga: guarda `{ status, code, exception }` em `getHttpErrorContext(request)` para o canonical log.
- **Validação/OpenAPI (T3.04):** DTO = `class XDto extends createZodDto(xSchema) {}`, importado como valor. Proibido `@ApiProperty`/`class-validator`. IDs: `uuidV7Schema`/`idParamSchema` (`http/validation/`). O `ZodValidationPipe` global gera `400 COMMON.VALIDATION_FAILED` + `errors`. **OpenAPI:** erro não se declara por rota (`withProblemDetails`). Mudou `problem-details.ts`? Mude `openapi/problem-details.schemas.ts` junto. CSP relaxada só em `/docs` (config de rota em `setup-api-docs.ts`); sem `enableCSPNonces`, que quebra os estilos do Scalar.
- **Testes:** unit ao lado do arquivo (`*.spec.ts`). e2e sobe o app com `createHttpTestApp()` (`test/support/`); rotas fake ficam em `test/support/http-fixtures.module.ts`, nunca em `src/`.
- **RequestContext (T3.05b):** toda unidade de trabalho roda num `RequestContext` (`correlationId`, `tenantId`, `actor`) em `AsyncLocalStorage` nativo (`context/als-request-context.ts`, sem `nestjs-cls`), lido só pela `RequestContextPort` (`src/shared/application/context/`), nunca da `request`. Fora de contexto, `current()` = `undefined` e o resto lança `RequestContextNotActiveError`. Só fronteiras escrevem: o hook `onRequest` (`http/context/`, via `configureHttpApp`) abre `ANONYMOUS` com `tenantId: null`, os guards da T5.06 chamam `setTenant`/`setActor` e consumers/jobs usam `run`/`runAsSystem`. O tenant **nunca** vem do body nem do JWT (ADR-0016).
- Sempre `run` (nunca `enterWith`) e hook *callback* (`done`), não `async`. O teste com socket real de `register-request-context-hooks.spec.ts` prova que o Fastify 5 mantém o contexto depois de ler o body. `x-correlation-id` válido = ≤ 128 chars em `[A-Za-z0-9._-]` (senão, UUIDv7 novo), ecoado na resposta (exposto no CORS) e no Problem Details. `ipAddress` (`request.ip`, nunca `x-forwarded-for` à mão) e `userAgent` são dados pessoais: vão ao envelope, não ao `payload` (ADR-0019).

## Persistência PostgreSQL (T3.05a · ADR-0031)
- Prisma 7 só via `PrismaService.client` (adapter `pg`). `DATABASE_URL` = papel de runtime **sem** `SUPERUSER`/`BYPASSRLS`; `DATABASE_MIGRATION_URL` (owner) é só do `prisma migrate` (`pnpm db:migrate` / `pnpm db:deploy`). Bypass de tenant = `SYSTEM_BYPASS` via `set_config`, nunca um papel privilegiado.
- IDs `@db.Uuid` **sem** `@default` (UUIDv7 do `UniqueEntityID`, ADR-0014). Toda tabela com `organization_id` tem `ENABLE` + `FORCE ROW LEVEL SECURITY` + a policy do ADR-0017 na migration. Sem `GRANT` na migration: o runtime ganha DML por `ALTER DEFAULT PRIVILEGES` (`docker/postgres/init-app-role.sh`).
- `database/prisma/generated/` é gerado (`pnpm db:generate`, roda no `postinstall`): não edite nem versione. SQL que o Prisma não expressa (índice parcial, RLS) vai à mão no `migration.sql`.

## i18n (T3.03)
- Dicionários em `i18n/locales/<lang>/errors/<ctx>.json`; o caminho vira o prefixo da chave (`en/errors/common.json` → `errors.common.*`). Módulo novo = `errors/<ctx>.json` em `en` **e** `pt-BR`.
- Idioma só pelo `Accept-Language` (`pt*` → `pt-BR`, `en*` → `en`, resto → `en`). Placeholders `{nome}` = chaves de `DomainError.args`; `null` vira `""`.
- `i18n/locales.spec.ts` barra: chave só em um idioma, `i18nKey` do código sem tradução, placeholder divergente. Ele lê o código com regex: mantenha `i18nKey: "errors.…"` **literal**. Os `.json` vão para o `dist` pelo `assets` do `nest-cli.json` (só `i18n/locales/`).

## Referência
[ADR-0029](../../../docs/decisions/0029-formato-do-erro-http-e-either-para-http.md) · [ADR-0016](../../../docs/decisions/0016-resolucao-tenant-ativo-por-requisicao.md) · [ADR-0019](../../../docs/decisions/0019-envelope-integration-event.md) · [ADR-0031](../../../docs/decisions/0031-papel-de-runtime-postgres-sem-bypassrls.md) · [ADR-0017](../../../docs/decisions/0017-isolamento-multi-tenant-rls.md) · [ADR-0013](../../../docs/decisions/0013-estrategia-de-logging-canonical-logs-e-custo.md) · [ADR-0026](../../../docs/decisions/0026-domain-error-nao-estende-error.md) · [07-i18n-and-errors.md](../../../docs/architecture/07-i18n-and-errors.md) · [08-api-docs.md](../../../docs/architecture/08-api-docs.md)
