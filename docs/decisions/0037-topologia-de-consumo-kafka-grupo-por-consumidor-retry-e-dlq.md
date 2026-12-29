# ADR-0037: Usar um consumer group por consumidor, retry em processo e DLQ por tópico

- **Status:** Substituído por [ADR-0039](./0039-entrega-de-integration-events-por-fila-no-postgres.md) (sem consumer groups nem `.dlq`; retry com backoff e `FAILED` na fila do PostgreSQL)
- **Data:** 2026-12-22
- **Aceito em:** 2026-12-23
- **Decisores:** José Victor
- **Tasks relacionadas:** T4.04a, T4.04b, T4.05a, T4.05b, T4.06, T11.01
- **Docs afetados:** [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) §5.6, [09-observability.md](../architecture/09-observability.md), [docs/events/catalog.md](../events/catalog.md), [ADR-0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md)

## Contexto

O §5.6 de [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) e o [ADR-0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md) descrevem o consumo assim: "falha após N retries (exponential backoff) → `<topic>.dlq` com stacktrace → commit do offset (não trava a partição)". Antes da T4.04, faltam definir:

1. **Granularidade do consumer group:** um por projector/subscriber, um por módulo ou um por aplicação. Isso decide se dá para refazer uma view sozinha (T11.01), como se mede o lag e o que uma falha atrasa.
2. **Mecanismo de retry:** bloqueante, em processo, ou tópicos de retry (`<topic>.retry.N`). A escolha interage com a ordem por agregado ([ADR-0036](./0036-ordem-por-agregado-no-relay-e-nos-projectors.md)).
3. **O que nunca deve ser repetido:** mensagem que não desserializa, envelope que não passa no contrato.
4. **Formato da mensagem na DLQ:** onde vão a causa e a origem, e se o stack trace vai para o header (visível no Redpanda Console) ou só para o log.
5. **Contexto de execução do handler:** com qual `RequestContext` ele roda (`tenantId`, `correlationId`, `actor`).

## Opções consideradas

### Granularidade do grupo
- **G1 — Um grupo por consumidor (`<APP_SLUG>.<consumerName>`)**
  - ✅ Offsets, lag e DLQ independentes; refazer uma view = resetar o offset de **um** grupo (T11.01).
  - ✅ Um projector lento não atrasa os outros consumidores do mesmo tópico.
  - ❌ Mais conexões e grupos (uma instância de consumer por consumidor e por processo).
- **G2 — Um grupo por módulo**
  - ✅ Menos conexões.
  - ❌ O replay de uma view força o reprocessamento de todos os consumidores do módulo; uma falha atrasa os vizinhos.
- **G3 — Um grupo por aplicação:** os mesmos contras da G2, ampliados.

### Retry
- **R1 — Em processo, bloqueando a partição**, com backoff exponencial + jitter e teto de tentativas; depois, DLQ + commit.
  - ✅ Mantém a ordem por agregado (a próxima mensagem da partição espera).
  - ✅ Nenhum tópico extra além do `.dlq`, que já está no catálogo.
  - ❌ Uma mensagem problemática atrasa a sua partição durante o retry (segundos).
- **R2 — Tópicos de retry (`.retry.1`, `.retry.2`)**
  - ✅ Não bloqueia a partição.
  - ❌ Quebra a ordem por agregado (o `v3` passa à frente do `v2` que está em retry), o que contradiz o ADR-0036.
  - ❌ Multiplica os tópicos e os grupos.
- **R3 — Retry infinito:** ❌ uma mensagem venenosa para a partição para sempre.

## Decisão

**G1 + R1, aceitas em 2026-12-23** conforme a recomendação, com as regras abaixo. É a combinação que preserva a ordem por agregado e torna o replay de uma view uma operação local.

1. **Grupo:** cada consumidor (projector ou subscriber) declara um `consumerName` kebab-case, único na aplicação. O grupo físico é `${KAFKA_TOPIC_PREFIX}${APP_SLUG}.${consumerName}`, e o mesmo `consumerName` é o `consumer_name` de `processed_events` ([ADR-0008](./0008-idempotencia-de-consumers.md)). Grupo novo começa do início do tópico (`auto.offset.reset=earliest`), para que um projector novo se construa a partir da retenção.
2. **Retry:** uma exceção no handler é repetida em processo até `KAFKA_CONSUMER_MAX_RETRIES` vezes (padrão 3), com backoff exponencial + full jitter (`KAFKA_CONSUMER_RETRY_BASE_MS`, padrão 1.000; teto `KAFKA_CONSUMER_RETRY_MAX_MS`, padrão 30.000). A próxima mensagem da partição só é processada depois. O tempo total de retry tem de caber no `max.poll.interval.ms` (validado no boot).
3. **Não-retentáveis vão direto para a DLQ** (sem retry): bytes sem o *framing* do Schema Registry, schema desconhecido, envelope que não passa no `contract.parse` e qualquer `NonRetryableMessageError` lançado pelo handler.
4. **`Left` não é falha de transporte:** o `Left` de um use case chamado por um subscriber é um resultado de negócio esperado. O UoW desfaz a transação ([ADR-0030](./0030-contrato-do-unit-of-work.md)), o runtime registra a linha canônica com `errorCode` e faz commit do offset, sem retry e sem DLQ.
5. **DLQ:** tópico `<topic>.dlq` (um por tópico, compartilhado pelos grupos). A mensagem é a original, byte a byte (mesma `key`, mesmo `value` com *framing*, mesmos headers), mais os headers `dlq-original-topic`, `dlq-original-partition`, `dlq-original-offset`, `dlq-consumer`, `dlq-error-type`, `dlq-error-message` (até 1 KB), `dlq-attempts` e `dlq-failed-at`. O stack trace vai **só** na linha `kafka.event.dlq` (`error`) do ADR-0013, correlacionada por `eventId`. Se a DLQ não aceitar a mensagem, o offset **não** é commitado e a mensagem volta.
6. **Contexto do handler:** cada mensagem roda num `RequestContext` novo, com `correlationId` e `tenantId` do envelope e `actor` `SYSTEM` ([ADR-0019](./0019-envelope-integration-event.md), trade-off dos workers). No `UnitOfWork`, isso resulta em `SYSTEM_BYPASS` ([ADR-0017](./0017-isolamento-multi-tenant-rls.md)), e o `organizationId` explícito no `where` continua obrigatório. O ator original continua disponível no envelope recebido.


## Consequências

- **Positivas:** replay por view (T11.01) sem afetar outros consumidores; lag e DLQ atribuíveis a um consumidor; ordem por agregado preservada durante falhas transitórias.
- **Negativas / trade-offs aceitos:** uma conexão de consumer por consumidor e por processo (pode ser consolidada no futuro sem mudar o contrato); uma partição fica parada durante o retry de uma mensagem (no máximo cerca de 1 + 2 + 4 s com os padrões).
- **Ações decorrentes:**
  - T4.04a: `consumerName`, nome do grupo e contexto `SYSTEM`.
  - T4.04b: retry, não-retentáveis, formato da DLQ e validação contra `max.poll.interval.ms`.
  - T4.05b: tratamento de `Left` no `BaseSubscriber`.
  - ✅ Feito no aceite: diagrama do §5.6 de [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md), seção de DLQ do [catálogo](../events/catalog.md) e regra no `AGENTS.md`.
  - O reprocessamento de mensagens da DLQ fica para um follow-up (ferramenta junto da T11.01).

## Regras para a IA

1. Todo consumidor declara um `consumerName` kebab-case único; o grupo é sempre `<prefixo><APP_SLUG>.<consumerName>`, nunca escrito à mão.
2. Nunca crie tópicos de retry (`.retry.N`): o retry é em processo e a única fila de falha é `<topic>.dlq`.
3. Erro de desserialização ou de contrato vai direto para a DLQ; nunca o repita.
4. O stack trace nunca vai para header de mensagem; vai só na linha `kafka.event.dlq`.
5. O handler roda como `SYSTEM` com `tenantId` e `correlationId` do envelope; nunca reutilize o `actor` do envelope como ator do contexto.
