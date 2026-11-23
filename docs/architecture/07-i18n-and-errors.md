> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

# 8. Internacionalização (`i18n` — `en` e `pt-BR`) e Tratamento de Erros

As entidades e casos de uso **não** retornam mensagens de erro hardcoded em um único idioma.
1. Todo erro de domínio herda de `DomainError` e define uma chave semântica de tradução (`i18nKey`) e argumentos dinâmicos:

```typescript
// src/modules/billing/domain/errors/plan-quota-exceeded.error.ts
export class PlanQuotaExceededError extends DomainError {
  constructor(feature: string, limit: number) {
    super({
      code: 'BILLING.PLAN_QUOTA_EXCEEDED',
      i18nKey: 'billing.errors.plan_quota_exceeded',
      args: { feature, limit },
      httpStatus: 403,
    })
  }
}
```

2. O controller converte o `Either` com `unwrapOrThrow(result)`: um `Left` vira `DomainErrorHttpException` (exceção da fronteira HTTP que embrulha o `DomainError`), e o `GlobalDomainExceptionFilter` a captura. O filtro também trata erros de validação (`400 COMMON.VALIDATION_FAILED`), exceções do Nest/Fastify e exceções não tratadas (`500 COMMON.INTERNAL_ERROR`, com `detail` genérico). Ele resolve o idioma do usuário via `nestjs-i18n` (header `Accept-Language: pt-BR` ou `en`) e responde em Problem Details ([RFC 9457](https://www.rfc-editor.org/rfc/rfc9457)) com `Content-Type: application/problem+json`. O formato e a tabela de mapeamento completos estão no [ADR-0029](../decisions/0029-formato-do-erro-http-e-either-para-http.md):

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

- `code` é o identificador estável para máquina; `detail` é a mensagem traduzida; `title` é a reason phrase do status, em inglês.
- `traceId`, `correlationId` e `timestamp` sempre existem (`null` quando não há valor).
- Erros de validação acrescentam `errors: [{ path, code, message }]`.
- O corpo nunca contém `stack`, `cause`, `args` nem a mensagem de uma exceção que não seja `DomainError`.
