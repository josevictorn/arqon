# src/shared/infra — plataforma (regras locais)

Infra transversal: config, HTTP, persistência, observabilidade. Módulos consomem por DI; nunca colocam regra de negócio aqui.

## Config (T3.01)
- Toda env passa pelo schema Zod de `config/env.schema.ts` e é lida via `EnvService.get()`. Proibido `process.env` fora de `config/`.
- Env nova = schema + `.env.example` + teste em `config/load-env.spec.ts`.

## HTTP (T3.02 · ADR-0029)
- `main.ts` e os e2e sobem o app pelos mesmos `createFastifyAdapter()` + `configureHttpApp()` (`http/bootstrap/`). Configuração HTTP nova entra aí, nunca só no `main.ts`.
- Fastify com `logger: false` (o log é a canonical line da T3.08a). Helmet com CSP padrão: não afrouxe globalmente.
- Todo erro HTTP sai pelo `GlobalDomainExceptionFilter` em Problem Details (RFC 9457, `application/problem+json`). Nunca monte corpo de erro à mão nem use `@Res()` para responder erro.
- Controller converte `Either` com `unwrapOrThrow(result)` e devolve o DTO de sucesso, nunca o `Either`.
- `DomainErrorHttpException` estende `Error` de propósito (exceção da fronteira, não `DomainError`); só o `unwrapOrThrow` a cria.
- O corpo nunca tem `stack`, `cause`, `args` nem a mensagem de exceção não-`DomainError`. `5xx` é sempre `COMMON.INTERNAL_ERROR` com `detail` genérico.
- Código de erro de plataforma (`5xx`, `405`, `413`, `415`...) fica em `http/errors/http-platform-errors.ts`, nunca como `DomainError`.
- `detail` vem do `ErrorMessageTranslator` (hoje devolve o `i18nKey`; a T3.03 troca por `nestjs-i18n`).
- O filtro não loga: guarda `{ status, code, exception }` em `getHttpErrorContext(request)` para o canonical log.

## Testes
- Unit ao lado do arquivo (`*.spec.ts`). e2e sobe o app com `createHttpTestApp()` (`test/support/`); rotas fake ficam em `test/support/http-fixtures.module.ts`, nunca em `src/`.

## Referência
[ADR-0029](../../../docs/decisions/0029-formato-do-erro-http-e-either-para-http.md) · [ADR-0013](../../../docs/decisions/0013-estrategia-de-logging-canonical-logs-e-custo.md) · [ADR-0026](../../../docs/decisions/0026-domain-error-nao-estende-error.md) · [07-i18n-and-errors.md](../../../docs/architecture/07-i18n-and-errors.md)
