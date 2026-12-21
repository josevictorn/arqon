# ADR-0033: Probes de saúde (`/health/*`) respondem no formato de probe, fora do Problem Details

- **Status:** Aceito (complementa o [ADR-0029](./0029-formato-do-erro-http-e-either-para-http.md))
- **Data:** 2026-12-19
- **Decisores:** José Victor
- **Tasks relacionadas:** T3.08c, T4.01
- **Docs afetados:** [09-observability.md](../architecture/09-observability.md), [AGENTS.md](../../AGENTS.md), `src/shared/infra/AGENTS.md`

## Contexto

A [T3.08c](../roadmap/tasks/T3.08c-metrics-health-ready.md) define o `GET /health/ready`: `200 { status: "ok", checks: { postgres: "up", … } }` quando todas as dependências respondem, e `503 { status: "error", checks: { …, redis: "down" } }` quando alguma falha. A task foi detalhada antes do [ADR-0029](./0029-formato-do-erro-http-e-either-para-http.md). A regra 1 desse ADR diz que toda resposta de erro HTTP sai pelo `GlobalDomainExceptionFilter` em Problem Details (`application/problem+json`) e proíbe `@Res()` para responder erro.

Quem lê o `/health/ready` é orquestrador (*readiness probe* do Kubernetes), load balancer ou monitor, não um cliente da API. Para eles, o `503` não indica um erro da requisição. Ele diz que a instância não deve receber tráfego agora. O corpo com o estado de cada dependência é o formato de fato desses probes (o mesmo do `@nestjs/terminus` e do Spring Actuator).

## Opções consideradas

### Opção A — Probe de saúde fora do Problem Details
O `200` e o `503` têm o mesmo formato (`{ status, checks }`). O controller define o status com `@Res({ passthrough: true })` → `reply.status(503)` e devolve o corpo normalmente.
- ✅ Formato estável para quem consome o probe: o mesmo corpo nos dois status, sem desvio por `content-type`.
- ✅ Não mexe no filtro, nos códigos de plataforma nem no i18n.
- ❌ Abre uma exceção (limitada a `/health/*`) à regra 1 do ADR-0029.

### Opção B — `503` em Problem Details com `checks` como membro de extensão
Um código `COMMON.SERVICE_UNAVAILABLE`, com chaves i18n, e o filtro levando `checks` para o corpo.
- ✅ Sem exceção ao ADR-0029.
- ❌ O `200` e o `503` ficam com formatos diferentes, e o `status` passa de texto (`"error"`) a número (`503`).
- ❌ Exige mudar o filtro e o schema de Problem Details por causa de uma rota de infra.

## Decisão

**Opção A.** Uma resposta de probe é um resultado de checagem, não um erro de API. O ganho de um formato único para orquestradores supera uma exceção bem delimitada: só controllers em `src/shared/infra/http/health/` podem usá-la, e só para definir o status de um corpo de probe.

## Consequências

- **Positivas:** o `/health/ready` segue o formato que a task e os orquestradores esperam. Novas dependências (Kafka na T4.01) entram como `HealthIndicator` sem mudar o formato.
- **Negativas / trade-offs aceitos:** o `503` do `/health/ready` não tem `code`, `traceId` nem `correlationId` no corpo. O diagnóstico fica na linha canônica (`level: error`), que traz o motivo de cada checagem que falhou (`healthCheckFailures`), o `correlationId` e o `traceId`.
- **Ações decorrentes:** T3.08c implementa e registra a regra no `AGENTS.md` (raiz e `src/shared/infra`) e no [09-observability.md](../architecture/09-observability.md).

## Regras para a IA

1. Só os controllers de `src/shared/infra/http/health/` podem responder fora do Problem Details, e só no formato `{ status: "ok" | "error", checks: Record<string, "up" | "down"> }`.
2. Nesses controllers, `@Res({ passthrough: true })` serve apenas para `reply.status(503)`. Nunca use `reply.send()` nem monte erro de API.
3. O corpo de um probe nunca contém mensagem, host, stack ou nome de erro do driver. O motivo vai só para a linha canônica, via `LogContextPort`.
4. Uma exceção ou falha inesperada no próprio controller de probe continua saindo pelo `GlobalDomainExceptionFilter` (`500` em Problem Details).
