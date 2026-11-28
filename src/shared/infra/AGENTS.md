# src/shared/infra — plataforma (regras locais)

Infra transversal: config, HTTP, persistência, observabilidade. Módulos consomem por DI; nunca colocam regra de negócio aqui.

## Config (T3.01)
- Toda env passa pelo schema Zod de `config/env.schema.ts` e é lida via `EnvService.get()`. Proibido `process.env` fora de `config/`.
- Env nova = schema + `.env.example` + teste em `config/load-env.spec.ts`.

## HTTP (T3.02 · T3.04 · ADR-0029)
- `main.ts` e os e2e sobem o app pelos mesmos `createFastifyAdapter()` + `configureHttpApp()` (`http/bootstrap/`). Configuração HTTP nova entra aí, nunca só no `main.ts`.
- Fastify com `logger: false` (o log é a canonical line da T3.08a). Helmet com CSP padrão: não afrouxe globalmente.
- Todo erro HTTP sai pelo `GlobalDomainExceptionFilter` em Problem Details (RFC 9457, `application/problem+json`). Nunca monte corpo de erro à mão nem use `@Res()` para responder erro.
- Controller converte `Either` com `unwrapOrThrow(result)` e devolve o DTO de sucesso, nunca o `Either`.
- `DomainErrorHttpException` estende `Error` de propósito (exceção da fronteira, não `DomainError`); só o `unwrapOrThrow` a cria.
- O corpo nunca tem `stack`, `cause`, `args` nem a mensagem de exceção não-`DomainError`. `5xx` é sempre `COMMON.INTERNAL_ERROR` com `detail` genérico.
- Código de erro de plataforma (`5xx`, `405`, `413`, `415`...) fica em `http/errors/http-platform-errors.ts`, nunca como `DomainError`.
- `detail` vem do `ErrorMessageTranslator`, implementado por `NestI18nErrorMessageTranslator` (`i18n/`).
- O filtro não loga: guarda `{ status, code, exception }` em `getHttpErrorContext(request)` para o canonical log.
- **Validação/OpenAPI (T3.04):** DTO = `class XDto extends createZodDto(xSchema) {}`, importado como valor. Proibido `@ApiProperty`/`class-validator`. IDs: `uuidV7Schema`/`idParamSchema` (`http/validation/`). O `ZodValidationPipe` global gera `400 COMMON.VALIDATION_FAILED` + `errors`.
- **OpenAPI:** erro não se declara por rota (`withProblemDetails`). Mudou `problem-details.ts`? Mude `openapi/problem-details.schemas.ts` junto. CSP relaxada só em `/docs` (config de rota em `setup-api-docs.ts`); sem `enableCSPNonces`, que quebra os estilos do Scalar.
- **Testes:** unit ao lado do arquivo (`*.spec.ts`). e2e sobe o app com `createHttpTestApp()` (`test/support/`); rotas fake ficam em `test/support/http-fixtures.module.ts`, nunca em `src/`.

## i18n (T3.03)
- Dicionários em `i18n/locales/<lang>/errors/<ctx>.json`; o caminho vira o prefixo da chave (`en/errors/common.json` → `errors.common.*`). Módulo novo = `errors/<ctx>.json` em `en` **e** `pt-BR`.
- Idioma só pelo `Accept-Language` (`pt*` → `pt-BR`, `en*` → `en`, resto → `en`). Placeholders `{nome}` = chaves de `DomainError.args`; `null` vira `""`.
- `i18n/locales.spec.ts` barra: chave só em um idioma, `i18nKey` do código sem tradução, placeholder divergente. Ele lê o código com regex: mantenha `i18nKey: "errors.…"` **literal**, nunca montado dinamicamente.
- Os `.json` vão para o `dist` pelo `assets` do `nest-cli.json`; pasta nova de locales fora de `i18n/locales/` não é copiada.

## Referência
[ADR-0029](../../../docs/decisions/0029-formato-do-erro-http-e-either-para-http.md) · [ADR-0013](../../../docs/decisions/0013-estrategia-de-logging-canonical-logs-e-custo.md) · [ADR-0026](../../../docs/decisions/0026-domain-error-nao-estende-error.md) · [07-i18n-and-errors.md](../../../docs/architecture/07-i18n-and-errors.md) · [08-api-docs.md](../../../docs/architecture/08-api-docs.md)
