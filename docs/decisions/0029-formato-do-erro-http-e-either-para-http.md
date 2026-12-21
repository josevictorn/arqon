# ADR-0029: Erros HTTP em Problem Details (RFC 9457) e `Either` → HTTP via `unwrapOrThrow`

- **Status:** Aceito — complementado por [ADR-0033](./0033-probes-de-saude-fora-do-problem-details.md) (probes de saúde `/health/*` respondem `{ status, checks }`, fora do Problem Details) e por [ADR-0035](./0035-integracao-externa-indisponivel-responde-503.md) (integração externa indisponível responde `503 COMMON.SERVICE_UNAVAILABLE`)
- **Data:** 2026-11-23
- **Decisores:** José Victor
- **Tasks relacionadas:** T3.02, T3.03, T3.04, T3.05b, T3.08a, T3.09
- **Docs afetados:** [07-i18n-and-errors.md](../architecture/07-i18n-and-errors.md), [T3.02](../roadmap/tasks/T3.02-http-layer-problem-details.md), [T3.03](../roadmap/tasks/T3.03-i18n.md), [T3.04](../roadmap/tasks/T3.04-zod-validation-openapi-scalar.md), [T3.05b](../roadmap/tasks/T3.05b-request-context-als.md), `src/shared/infra/AGENTS.md` (criado na T3.02)

## Contexto

A T3.02 cria o `GlobalDomainExceptionFilter`, que é a única saída de erro da API. Esse formato é um **contrato público**: o frontend, os SDKs e os testes e2e dependem dele, e mudar depois quebra clientes. Três perguntas precisam de resposta antes da implementação.

**1. Formato do corpo.** O [07-i18n-and-errors.md](../architecture/07-i18n-and-errors.md) mostra `{ code, message, statusCode, traceId, timestamp }` e chama isso de "RFC 7807 Problem Details". Mas esses membros não são os da RFC. A RFC 7807 foi substituída pela [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) (2023), que define os membros `type`, `title`, `status`, `detail` e `instance`, o media type `application/problem+json` e permite membros de extensão. O texto atual mistura os dois e não é nenhum deles.

**2. Como um `Left<DomainError>` vira resposta.** O [ADR-0026](./0026-domain-error-nao-estende-error.md) diz que `DomainError` não estende `Error` e nunca é lançado. Mas o mecanismo de erro do Nest (filtros) só reage a exceções lançadas. Alguma peça precisa fazer a ponte entre o valor devolvido pelo use case e o filtro.

**3. Status do erro de validação de entrada.** A T3.04 introduz o `ZodValidationPipe`. O domínio já usa `422` para regra de negócio (`COMMON.INVALID_ID`, `COMMON.INVALID_EVENT_NAME`). É preciso decidir se request malformado usa `400` ou `422`.

Restrições já decididas:
- [ADR-0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md): sem stack trace em 4xx; `5xx` loga `error` com stack **no log**, nunca na resposta; a fronteira HTTP loga uma única vez.
- [ADR-0026](./0026-domain-error-nao-estende-error.md): `DomainError` é sempre 4xx (`DomainErrorHttpStatus` = `400 | 401 | 403 | 404 | 409 | 422 | 429`); um `5xx` nunca é `DomainError`. `args` pode ter dados de debug.
- `traceId` vem do OpenTelemetry (T3.08b) e `correlationId` do `RequestContext` (T3.05b); nenhum dos dois existe ainda na T3.02.

## Opções consideradas

### Pergunta 1 — Formato do corpo

#### Opção 1A — Manter o formato do blueprint (`{ code, message, statusCode, traceId, timestamp }`)
- ✅ Já está documentado; zero trabalho de doc.
- ❌ Chama de RFC 7807 algo que não é. Clientes e ferramentas que entendem Problem Details (bibliotecas de cliente HTTP, gateways, Scalar/OpenAPI) não reconhecem os campos.
- ❌ Não tem `instance` nem lugar padronizado para erros de validação por campo.

#### Opção 1B — RFC 9457 com `type` por erro (`type: "https://<dominio>/errors/billing/plan-quota-exceeded"`)
- ✅ Totalmente idiomático: o `type` é o identificador do problema e pode apontar para documentação.
- ❌ O boilerplate não tem domínio nem página de erros para hospedar essas URIs. URIs que não resolvem, ou que cada projeto derivado precisa reescrever, são piores que nenhuma.
- ❌ Duplica a informação que já existe em `code`.

#### Opção 1C — RFC 9457 com `type: "about:blank"` + membros de extensão (recomendada)
- ✅ Corpo válido pela RFC: os membros padrão estão lá e `about:blank` é o valor que a própria RFC prevê quando não há URI de documentação.
- ✅ O identificador estável para máquina é a extensão `code` (`BILLING.PLAN_QUOTA_EXCEEDED`), que já existe no `DomainError` e não depende de domínio.
- ✅ Um projeto derivado pode passar a usar URIs em `type` depois sem quebrar quem lê `code`.
- ❌ Clientes antigos que liam `message`/`statusCode` mudam para `detail`/`status`. Hoje não há clientes, então o custo é zero agora e alto depois.

### Pergunta 2 — `Either` → HTTP

#### Opção 2A — Helper `unwrapOrThrow(result)` no controller + `DomainErrorHttpException` (recomendada)
- ✅ O controller devolve o tipo de sucesso (`Promise<UserResponseDto>`), então o OpenAPI (T3.04) e o TypeScript enxergam o retorno real.
- ✅ A conversão é explícita, em uma linha, no único lugar que conhece HTTP (`presentation/`). Use cases continuam sem lançar nada.
- ✅ O filtro trata uma única exceção conhecida e não precisa inspecionar valores.
- ❌ Existe uma exceção da fronteira que embrulha um `DomainError`. Precisa ficar claro que ela é da camada HTTP e não um `DomainError` lançado.
- ❌ Esquecer o `unwrapOrThrow` e devolver o `Either` cru é possível. Mitigação: o tipo de retorno do controller não aceita `Either`, e há regra para a IA.

#### Opção 2B — Interceptor global que desembrulha o `Either` devolvido pelo controller
- ✅ Controller não chama nada: `return this.useCase.execute(cmd)`.
- ❌ A assinatura do controller vira `Promise<Either<DomainError, UserDto>>`. O OpenAPI e os clientes gerados perdem o tipo de sucesso, ou cada rota precisa repetir o tipo em decorator.
- ❌ Mágica implícita: quem lê o controller não vê onde o erro vira HTTP. O interceptor também precisa detectar `Either` em runtime (`instanceof Left`).

#### Opção 2C — Controller monta a resposta com `@Res()`
- ✅ Sem exceção nenhuma.
- ❌ Desliga interceptors e serialização do Nest na rota (inclusive o canonical log da T3.08a), repete código de formatação em todo controller e espalha o formato do erro.

#### Opção 2D — Lançar o próprio `DomainError` e o filtro captura
- ❌ Viola o [ADR-0026](./0026-domain-error-nao-estende-error.md). Descartada.

### Pergunta 3 — Status de validação de entrada

#### Opção 3A — `400 COMMON.VALIDATION_FAILED` para request inválido; `422` para regra de negócio (recomendada)
- ✅ Separa "o request não tem o formato do contrato" (o cliente mandou errado, `400`) de "o request é bem formado mas o domínio recusa" (`422`, como `COMMON.INVALID_ID` já faz).
- ✅ Bate com o default do Nest e da maioria das APIs públicas, então os clientes não se surpreendem.

#### Opção 3B — `422` para tudo
- ✅ Um único status para "não aceito".
- ❌ Mistura erro de contrato com regra de negócio no mesmo status, e o cliente precisa ler `code` para saber se é bug dele ou regra do domínio.

## Decisão

Adotamos a Opção **1C**, a Opção **2A** e a Opção **3A**, detalhadas abaixo. O formato segue a RFC 9457 sem depender de URIs que o boilerplate não tem como hospedar, e o `code` continua sendo o identificador estável para máquina. O `unwrapOrThrow` deixa a conversão explícita no controller sem esconder o tipo de sucesso do OpenAPI e sem lançar `DomainError` (ADR-0026). Separar `400` (contrato) de `422` (regra de negócio) diz ao cliente se o erro é dele ou do domínio sem precisar ler `code`.

### 1. Formato: Problem Details RFC 9457

Toda resposta de erro tem `Content-Type: application/problem+json; charset=utf-8` e este corpo:

```json
{
  "type": "about:blank",
  "title": "Forbidden",
  "status": 403,
  "detail": "O limite do seu plano para 'max_members' (5) foi atingido. Faça upgrade para continuar.",
  "instance": "/organizations/0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b/members",
  "code": "BILLING.PLAN_QUOTA_EXCEEDED",
  "traceId": "0af7651916cd43dd8448eb211c80319c",
  "correlationId": "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6c",
  "timestamp": "2026-10-29T20:05:00.000Z"
}
```

| Membro | Origem | Regra |
|---|---|---|
| `type` | fixo | Sempre `"about:blank"`. |
| `title` | status HTTP | Reason phrase padrão do status, em inglês, **não** traduzida (`"Not Found"`, `"Unprocessable Content"`). É o que a RFC pede para `about:blank`. |
| `status` | `DomainError.httpStatus` / exceção | Igual ao status da resposta. |
| `detail` | `i18nKey` + `args` | Mensagem traduzida para o idioma do request (T3.03). Na T3.02, é o próprio `i18nKey`. Em `5xx`, sempre o texto genérico de `COMMON.INTERNAL_ERROR`. |
| `instance` | request | Path da requisição **sem query string** (a query pode ter tokens ou PII). |
| `code` | `DomainError.code` / código de infra | Identificador estável para máquina. É o campo que clientes usam para decidir o que fazer. |
| `traceId` | `trace.getActiveSpan()?.spanContext().traceId` | `null` enquanto não há span ativo (antes da T3.08b). |
| `correlationId` | `RequestContext` | `null` até a T3.05b. |
| `timestamp` | relógio | ISO 8601 em UTC. |
| `errors` | só em `COMMON.VALIDATION_FAILED` | `[{ path, code, message }]`: `path` em dot-notation (`address.zipCode`, `items.0.sku`), `code` = código da issue do Zod, `message` traduzida. Ausente nos outros erros. |

Os membros `traceId`, `correlationId` e `timestamp` **sempre existem** (com `null` quando não há valor) para o schema do OpenAPI ser estável. `errors` é o único membro opcional.

**Nunca** aparecem no corpo: `stack`, `cause`, `args`, a `message` de uma exceção nativa, nomes de classe, SQL ou qualquer dado de infra. `args` fica de fora porque o [ADR-0026](./0026-domain-error-nao-estende-error.md) permite que carregue dados de debug. O que o cliente precisa ver de `args` já está interpolado em `detail`.

### 2. Mapeamento das exceções no `GlobalDomainExceptionFilter`

| O filtro recebe | `status` | `code` |
|---|---|---|
| `DomainErrorHttpException` | `domainError.httpStatus` | `domainError.code` |
| `ZodValidationException` (T3.04) | `400` | `COMMON.VALIDATION_FAILED` (+ `errors`) |
| `HttpException` do Nest ou erro do Fastify com `statusCode` 4xx, status `404` | `404` | `COMMON.ROUTE_NOT_FOUND` |
| `HttpException` do Nest ou erro do Fastify com outro `statusCode` 4xx (`400` JSON inválido, `405`, `413`, `415`...) | o mesmo status | código de infra fixo por status, definido numa tabela em `src/shared/infra/http/errors/` (ex.: `COMMON.MALFORMED_REQUEST`, `COMMON.PAYLOAD_TOO_LARGE`, `COMMON.UNSUPPORTED_MEDIA_TYPE`), com fallback `COMMON.BAD_REQUEST` |
| Qualquer outra coisa (inclusive `HttpException` 5xx) | `500` | `COMMON.INTERNAL_ERROR` |

- `COMMON.ROUTE_NOT_FOUND` e `COMMON.VALIDATION_FAILED` são `DomainError` em `src/shared/core/errors/common-errors.ts` (são 4xx e cabem em `DomainErrorHttpStatus`).
- `COMMON.INTERNAL_ERROR` e os códigos de plataforma (`405`, `413`, `415`...) **não** são `DomainError`: são constantes de infra em `src/shared/infra/http/errors/`, com `code` + `i18nKey` no mesmo padrão. `405`/`413`/`415` nem cabem em `DomainErrorHttpStatus`.
- O `detail` de uma exceção do Nest/Fastify também vem do `i18nKey` do código, nunca da mensagem da exceção (`"Cannot GET /x"`, `"Unexpected token } in JSON"`).
- O filtro não loga. Ele deixa disponíveis, para o interceptor de canonical log da T3.08a, o `status`, o `code` e a exceção original (que só é logada com stack quando o status é `5xx`, conforme o ADR-0013).

### 3. `Either` → HTTP: `unwrapOrThrow` + `DomainErrorHttpException`

Ambos ficam em `src/shared/infra/http/errors/` e são usados só por controllers (`presentation/`):

```typescript
// src/modules/iam/presentation/http/users.controller.ts
@Get(":id")
async findById(@Param() params: UserIdParamsDto): Promise<UserResponseDto> {
  const result = await this.findUserById.execute({ id: params.id });
  return UserResponseDto.from(unwrapOrThrow(result));
}
```

```typescript
// src/shared/infra/http/errors/unwrap-or-throw.ts
export function unwrapOrThrow<R>(result: Either<DomainError, R>): R {
  if (result.isLeft()) throw new DomainErrorHttpException(result.value);
  return result.value;
}
```

- `DomainErrorHttpException` **estende `Error` de propósito**: é uma exceção da fronteira HTTP que embrulha um `DomainError` (`readonly domainError`), não um `DomainError`. Isso não viola o ADR-0026, que proíbe lançar o `DomainError` em si. O JSDoc da classe diz isso.
- O stack dessa exceção nunca é serializado nem logado (é sempre 4xx).
- Use cases, entidades e repositórios continuam sem lançar `DomainError` e sem conhecer `DomainErrorHttpException`.

### 4. Validação de entrada: `400`

- Request que não passa no schema Zod do DTO (body, query, params, inclusive `:id` que não é UUIDv7) → `400 COMMON.VALIDATION_FAILED` com `errors`.
- Regra de negócio que recusa um valor bem formado → o `DomainError` do domínio, normalmente `422` (`COMMON.INVALID_ID`, `COMMON.INVALID_EVENT_NAME`) ou `409`.

## Consequências

- **Positivas:**
  - Um único formato de erro, válido pela RFC 9457, para todas as origens (domínio, validação, plataforma, exceção não tratada).
  - `5xx` nunca vaza mensagem, stack ou dado interno; o e2e da T3.02 com `new Error("db password=secret")` prova isso.
  - Controllers mantêm o tipo de retorno real, e o OpenAPI da T3.04 documenta sucesso e erro (schema `ProblemDetails` único) sem decorator extra por rota.
  - `traceId` e `correlationId` na resposta permitem ao suporte achar a linha do canonical log a partir do que o cliente reportou.
- **Negativas / trade-offs aceitos:**
  - O texto do [07-i18n-and-errors.md](../architecture/07-i18n-and-errors.md) muda (`message` → `detail`, `statusCode` → `status`).
  - `title` fica em inglês mesmo com `Accept-Language: pt-BR`. A mensagem traduzida para o usuário é `detail`.
  - Existe uma classe que estende `Error` e carrega um `DomainError`; o limite é mantido por regra para a IA e pelo JSDoc.
  - Esquecer o `unwrapOrThrow` e devolver um `Either` é possível; o tipo de retorno do controller e o code review pegam isso.
- **Ações decorrentes:**
  - **T3.02:** implementar o formato e a tabela de mapeamento acima, `unwrapOrThrow`, `DomainErrorHttpException`, `COMMON.ROUTE_NOT_FOUND`, `COMMON.VALIDATION_FAILED`, `COMMON.INTERNAL_ERROR` e os códigos de plataforma; conferir que o [07-i18n-and-errors.md](../architecture/07-i18n-and-errors.md) (já atualizado junto com este ADR) bate com a implementação; registrar as regras em `src/shared/infra/AGENTS.md`.
  - **T3.03:** trocar a implementação padrão de `ErrorMessageTranslator` (que devolve o `i18nKey`) pela de `nestjs-i18n`; criar as chaves de todos os códigos acima em `en` e `pt-BR`; responder com `Content-Language` do idioma usado.
  - **T3.04:** mapear `ZodValidationException` para `400` com `errors`; publicar o schema `ProblemDetails` no OpenAPI.
  - **T3.05b:** preencher `correlationId`.
  - **T3.09:** `429` usa este formato (e o header `Retry-After`).

## Regras para a IA

1. Toda resposta de erro HTTP sai pelo `GlobalDomainExceptionFilter` no formato deste ADR, com `Content-Type: application/problem+json`. Nunca monte corpo de erro à mão em controller, guard ou interceptor, e nunca use `@Res()` para responder erro.
2. Controller transforma `Either` em resposta com `unwrapOrThrow(result)`. O tipo de retorno do controller é o DTO de sucesso, nunca `Either`. Use cases, entidades e repositórios nunca lançam `DomainError` nem `DomainErrorHttpException`.
3. O corpo de erro nunca contém `stack`, `cause`, `args`, a `message` de uma exceção não-`DomainError` ou detalhe de infra. Em `5xx`, `code` é sempre `COMMON.INTERNAL_ERROR` e `detail` é o texto genérico.
4. Request que não passa no schema do DTO é `400 COMMON.VALIDATION_FAILED` com `errors: [{ path, code, message }]`. `422` é só para `DomainError` de regra de negócio.
5. Código de erro de plataforma (status que não é de negócio, ou `5xx`) é constante de infra em `src/shared/infra/http/errors/`, nunca uma subclasse de `DomainError`.
