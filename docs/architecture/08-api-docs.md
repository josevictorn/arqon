> Extraído do blueprint original e atualizado na T3.04. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

# 9. Documentação com Scalar API + `nestjs-zod`

Um único schema Zod por DTO valida o request **e** gera o OpenAPI. Não existe `@ApiProperty` nem `class-validator`: duplicar o contrato em decorators é proibido.

## DTO de entrada

```typescript
// src/modules/tenancy/presentation/http/dtos/create-organization.dto.ts
import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

export const createOrganizationSchema = z.object({
  name: z.string().min(3).max(80).describe('Nome de exibição da organização'),
  slug: z.string().regex(/^[a-z0-9-]+$/).optional().describe('Identificador único na URL'),
})

export class CreateOrganizationDto extends createZodDto(createOrganizationSchema) {}
```

- O DTO entra no controller com **import de valor** (`import { CreateOrganizationDto }`). `import type` apaga a metadata e a validação some sem erro.
- `.describe()` vira `description` no OpenAPI; `.optional()` tira o campo de `required`.
- IDs (params e body) usam `uuidV7Schema` de `src/shared/infra/http/validation/` (ADR-0014). Para `:id`, use `@Param() { id }: IdParamDto`, com `class IdParamDto extends createZodDto(idParamSchema) {}`.

## Validação (runtime)

- `ZodValidationPipe` é global (`APP_PIPE`, `ValidationModule`): todo `createZodDto` usado em `@Body()`, `@Query()` ou `@Param()` é validado.
- A falha vira `400 COMMON.VALIDATION_FAILED` em Problem Details ([ADR-0029](../decisions/0029-formato-do-erro-http-e-either-para-http.md)): `detail` traduzido pelo `Accept-Language` e `errors: [{ path, code, message }]`. `path` usa dot-notation (`items.0.sku`), `code` é o código da issue do Zod e `message` é a mensagem do Zod, ainda sem tradução.
- Request bem formado que o domínio recusa continua sendo o `DomainError` do use case (normalmente `422`/`409`).

## Documento OpenAPI

Montado em `src/shared/infra/http/openapi/` e servido por `configureHttpApp()` (o mesmo setup do `main.ts` e dos e2e):

| Item | Origem |
|---|---|
| `info.title` | `APP_NAME` (nunca `arqon` hardcoded, ADR-0012) |
| `info.version` | `version` do `package.json` |
| Security schemes | `bearer` (JWT) e `organization` (header `X-Organization-Id`, ADR-0016) |
| Schemas de DTO | Zod, via `cleanupOpenApiDoc` do `nestjs-zod` |
| Erros | `ProblemDetails` e `ValidationProblemDetails` (schemas Zod em `problem-details.schemas.ts`), adicionados a **toda** operação: `default` → `ProblemDetails`; `400` → `ValidationProblemDetails` ou `ProblemDetails` quando a operação tem body, query ou params. Uma resposta declarada pela rota prevalece. |

## Rotas

| Rota | Conteúdo |
|---|---|
| `GET /docs` | Scalar API Reference (`@scalar/nestjs-api-reference`, `withFastify`) |
| `GET /docs/openapi.json` | Documento OpenAPI 3.0 |

- Ligadas por `API_DOCS_ENABLED` (default `true`, exceto `NODE_ENV=production`, em que o default é `false`). Desligadas, respondem `404` em Problem Details.
- A CSP do Helmet muda **só** em `/docs`: `script-src` libera o bundle do Scalar no jsDelivr e o script inline de configuração por **nonce por resposta**, e `img-src` aceita `https:`. Todas as outras rotas mantêm a CSP padrão da T3.02.
