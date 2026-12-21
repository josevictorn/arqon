# ADR-0035: Integração externa indisponível responde `503 COMMON.SERVICE_UNAVAILABLE`

- **Status:** Aceito (complementa o [ADR-0029](./0029-formato-do-erro-http-e-either-para-http.md))
- **Data:** 2026-12-21
- **Decisores:** José Victor
- **Tasks relacionadas:** T3.10, T5.02, T5.03, T5.04
- **Docs afetados:** [07-i18n-and-errors.md](../architecture/07-i18n-and-errors.md), [05-integrations-resilience.md](../architecture/05-integrations-resilience.md), `src/shared/infra/AGENTS.md`, `src/integrations/AGENTS.md`

## Contexto

A [T3.10](../roadmap/tasks/T3.10-resilience-module.md) pede que um circuito aberto chegue ao cliente HTTP como `503` em Problem Details, com `code` `COMMON.SERVICE_UNAVAILABLE` traduzido e `Retry-After` quando o breaker souber quando volta a testar o provedor ([ADR-0005](./0005-biblioteca-de-resiliencia.md)).

A regra 3 e a tabela de mapeamento do [ADR-0029](./0029-formato-do-erro-http-e-either-para-http.md) dizem que **todo** `5xx` responde `500 COMMON.INTERNAL_ERROR` com `detail` genérico. A task foi detalhada sem prever esse conflito.

Os casos em que uma integração externa falha de forma temporária são:
- circuito aberto (`BrokenCircuitError` do `cockatiel`);
- bulkhead cheio (`BulkheadRejectedError`);
- a última tentativa estourou o timeout (`TaskCancelledError`);
- os retries acabaram e o provedor continuou falhando com 5xx, 429 ou erro de rede (`TransientIntegrationError`), com o circuito ainda fechado.

Nenhum deles é um defeito nosso. `500 "erro inesperado"` engana o cliente e o alerta, e esconde a informação útil: tentar de novo mais tarde resolve.

## Opções consideradas

### Opção A — manter `500 COMMON.INTERNAL_ERROR` para tudo
- ✅ Nenhuma mudança no ADR-0029.
- ❌ O cliente não distingue "a API quebrou" de "um provedor está fora; tente de novo". Não há onde pôr o `Retry-After`.
- ❌ Contraria a T3.10 e o objetivo do ADR-0005 (fail-fast informativo).

### Opção B — `503 COMMON.SERVICE_UNAVAILABLE` só para circuito aberto, bulkhead cheio e timeout
- ✅ Resolve o caso do circuito aberto pedido na task.
- ❌ Um provedor que falha nas 4 tentativas ainda responde `500`, enquanto a chamada seguinte (circuito aberto) responde `503`. O mesmo incidente aparece com dois códigos.

### Opção C — `503 COMMON.SERVICE_UNAVAILABLE` para toda falha transitória de integração
- ✅ Um código por incidente: "provedor externo indisponível agora".
- ✅ `Retry-After` quando o breaker sabe quando vai testar o provedor de novo.
- ❌ Um segundo código `5xx` além de `COMMON.INTERNAL_ERROR` (exceção explícita à regra 3 do ADR-0029).

## Decisão

**Opção C.** `IntegrationUnavailableError` (circuito aberto, bulkhead cheio, timeout) e `TransientIntegrationError` (retries esgotados) respondem `503` com `code` `COMMON.SERVICE_UNAVAILABLE` e `detail` genérico traduzido (`errors.common.service_unavailable`). O header `Retry-After` (segundos, inteiro ≥ 1) vai na resposta quando o circuito está aberto e o tempo até o `half_open` é conhecido. O corpo nunca nomeia a integração, o provedor ou a causa: isso fica no log e nas métricas. Qualquer outro `5xx` continua `500 COMMON.INTERNAL_ERROR` (ADR-0029).

## Consequências

- **Positivas:** o cliente sabe que pode tentar de novo e quando. Dashboards separam "nosso bug" (`500`) de "provedor fora" (`503`).
- **Negativas / trade-offs aceitos:** a regra 3 do ADR-0029 passa a ter uma exceção. A linha canônica do `503` continua `error` (é `5xx`), com a exceção original, como manda o ADR-0013.
- **Ações decorrentes:**
  - **T3.10:** constante `SERVICE_UNAVAILABLE` em `src/shared/infra/http/errors/http-platform-errors.ts`; mapear as duas exceções no `resolveHttpError`; o `GlobalDomainExceptionFilter` escreve `Retry-After`; chave `errors.common.service_unavailable` em `en` e `pt-BR`; atualizar [07-i18n-and-errors.md](../architecture/07-i18n-and-errors.md).

## Regras para a IA

1. Só `IntegrationUnavailableError` e `TransientIntegrationError` (`src/shared/infra/resilience/`) viram `503 COMMON.SERVICE_UNAVAILABLE`. Todo outro `5xx` continua `500 COMMON.INTERNAL_ERROR`.
2. O corpo do `503` é o Problem Details padrão, com `detail` genérico traduzido: nunca o nome da integração, do provedor, a mensagem do SDK ou a causa.
3. `Retry-After` só sai quando o breaker informa o tempo até o `half_open`. Nunca invente um valor fixo.
4. Adapter não converte essas exceções em `DomainError`: elas sobem até o filtro. Erro de negócio do provedor (4xx) continua virando erro tipado do contrato (ADR-0005).
