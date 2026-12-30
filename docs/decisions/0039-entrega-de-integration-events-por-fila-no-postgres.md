# ADR-0039: Entregar Integration Events por uma fila no PostgreSQL, sem Kafka

- **Status:** Aceito — complementado por [ADR-0040](./0040-projector-com-varios-documentos-por-evento.md) (`orderingKey` = chave do grupo quando um evento afeta vários documentos)
- **Data:** 2026-12-29
- **Aceito em:** 2026-12-29
- **Decisores:** José Victor
- **Tasks relacionadas:** T4.03a (revisada), T4.07a, T4.07b, T4.08–T4.14; canceladas: T4.01b, T4.02, T4.03b, T4.04a, T4.04b, T4.05a, T4.05b, T4.06
- **Substitui:** [ADR-0004](./0004-cliente-kafka.md), [ADR-0007](./0007-outbox-relay.md), [ADR-0008](./0008-idempotencia-de-consumers.md), [ADR-0020](./0020-schema-registry-json-schema.md), [ADR-0036](./0036-ordem-por-agregado-no-relay-e-nos-projectors.md), [ADR-0037](./0037-topologia-de-consumo-kafka-grupo-por-consumidor-retry-e-dlq.md); em parte [ADR-0011](./0011-infraestrutura-local.md) (profile `messaging`) e [ADR-0021](./0021-redpanda-e-rustfs-na-infra-local.md) (Redpanda; o RustFS fica)
- **Complementa:** [ADR-0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md), [ADR-0019](./0019-envelope-integration-event.md), [ADR-0030](./0030-contrato-do-unit-of-work.md), [ADR-0038](./0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md)
- **Docs afetados:** [AGENTS.md](../../AGENTS.md), [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) e os demais `docs/architecture/*` que citam Kafka, [docs/events/catalog.md](../events/catalog.md), [docs/glossary.md](../glossary.md), specs e PRDs dos módulos, [ROADMAP](../roadmap/ROADMAP.md)

## Contexto

Os ADRs 0004, 0007, 0008, 0020 e 0036–0038 desenham o caminho de um Integration Event em oito etapas: transação do command com Outbox, relay com um evento por agregado em voo, serialização no Schema Registry, publicação no Kafka, consumer group por consumidor, desserialização, handler com idempotência própria e confirmação de offset com retry e DLQ.

Só a primeira etapa (T3.05c) e o producer (T4.01a) estão prontos; restam 9 tasks na F4. Todo esse caminho existe para levar um evento de uma tabela do PostgreSQL até handlers que rodam **no mesmo processo** e, na maioria, gravam **no mesmo PostgreSQL**. O custo:

- um serviço a mais (Redpanda + Console) no compose, no CI e nos testes, com isolamento de tópicos por arquivo;
- Schema Registry com registro `BACKWARD` no boot e *framing* Confluent;
- duas formas de idempotência (`processed_events` no PG, `_processedEventIds` no Mongo);
- guarda de versão por agregado e tombstone nos projectors, porque eles aplicam deltas (`$inc`, `$set` parcial).

O MongoDB continua como banco de leitura; a decisão é só sobre o transporte dos eventos e sobre como os consumidores ficam idempotentes.

## Opções consideradas

### Opção A — Manter o Kafka (ADRs atuais)
- ✅ Padrão de mercado; replay; consumidores fora da aplicação; escala alta; T4.01a pronta.
- ❌ 9 tasks pendentes; Redpanda no compose e no CI; Schema Registry; duas idempotências; guarda de versão e tombstone; cluster gerenciado em produção.

### Opção B — Fila de entregas própria no PostgreSQL
- ✅ Efeito no PG e conclusão da entrega no mesmo commit: exatamente uma vez, sem `processed_events`.
- ✅ Ordem por chave; nenhum serviço novo; testes determinísticos (esvaziar a fila e conferir).
- ✅ Reversível: um relay para o Kafka pode ler o mesmo Outbox no futuro, sem mexer nos módulos.
- ❌ Carga no PostgreSQL principal; algumas centenas de linhas de fila para manter; sem replay nativo; sem consumidores externos.

### Opção C — `pg-boss`
- ✅ Retry, backoff, dead letter e cron prontos.
- ❌ Sem ordem por chave; jobs no pool e no schema próprios do `pg-boss`, fora da transação do Prisma, então `processed_events` volta; dependência nova com majors sob o ADR-0022.

### Opção D — Checkpoint por consumidor sobre o Outbox (estilo offset)
- ✅ Sem fan-out; replay movendo o checkpoint.
- ❌ A ordem de commit difere da ordem de `seq` entre transações concorrentes (exige `pg_snapshot_xmin` para não pular eventos); um evento com falha trava o consumidor inteiro, ou exige uma tabela de falhas, que é a opção B.

### Opção E — Reações síncronas na mesma transação
- ✅ O mais simples; consistência forte.
- ❌ Acopla módulos na transação (uma falha no audit derruba o cadastro); a latência da requisição soma todos os handlers; o Mongo continuaria assíncrono.

## Decisão

**Opção B, aceita em 2026-12-29** a partir do documento de proposta revisado pelo decisor, com as recomendações das questões em aberto (itens 2, 3, 6 e 9 abaixo).

1. **Outbox vira o registro dos eventos.** `outbox_events` continua (o nome fica) e guarda o envelope do ADR-0019 por `OUTBOX_RETENTION_DAYS` (padrão 7). As colunas do relay saem (`status`, `attempts`, `last_error`, `next_attempt_at`, `published_at`, `headers`); `topic` passa a `event_name`.
2. **Fila `event_deliveries`:** uma linha por par (evento, consumidor), com `id` (UUIDv7), `seq` (identity), `event_id` (FK `RESTRICT` para o Outbox), `consumer`, `ordering_key`, `status` (`PENDING` | `FAILED`), `attempts`, `next_attempt_at`, `last_error`, `failed_at`; `UNIQUE (event_id, consumer)`; índices parciais em `status = 'PENDING'`. Tabela de infraestrutura, **sem RLS**. A entrega concluída é **apagada**.
3. **Fan-out na escrita.** No fechamento da transação, depois do Outbox, o `PrismaUnitOfWork` grava uma entrega por consumidor registrado para o evento e chama `pg_notify('outbox_new_event')`. O registro (`IntegrationEventSubscriptions.consumersOf(eventName)`, porta em `src/shared/application/messaging/`) vem dos decorators do ADR-0038, descobertos no boot, e é carregado **na API e no worker**.
4. **Consumidor:** nome `<ctx>.<nome-kebab>`, gravado no banco (renomear exige migration). Chave de ordenação opcional por handler (`@OnIntegrationEvent(contract, { orderingKey })`); o padrão é `aggregateId`.
5. **Worker:**
   - acorda por `LISTEN` numa conexão `pg` dedicada (`DATABASE_LISTEN_URL`, padrão `DATABASE_URL`; o Prisma e o PgBouncer em modo *transaction* não suportam `LISTEN`), por uma ronda a cada `EVENT_WORKER_POLL_INTERVAL_MS` (5 s) e no boot e na reconexão; avisos que chegam durante o trabalho só marcam "tem mais";
   - pega uma entrega com `FOR UPDATE SKIP LOCKED`, só de consumidores que conhece, só se não houver outra `PENDING` mais antiga do mesmo `(consumer, ordering_key)`; o claim já soma a tentativa e empurra `next_attempt_at` para depois do timeout (*lease*);
   - valida o envelope com o contrato, abre um `RequestContext` `SYSTEM` com `tenantId`, `correlationId` e `traceparent` do envelope e roda o handler em `uow.execute()` com timeout `EVENT_HANDLER_TIMEOUT_MS` (30 s); um `uow.execute` do handler se junta a essa transação (ADR-0030, 5A);
   - antes do commit, `DELETE ... WHERE id = :id AND attempts = :attempts RETURNING id`; zero linhas = *lease* perdido, rollback;
   - falha (exceção, `Left`, timeout): rollback, `last_error` e backoff exponencial com jitter (2 s a 10 min); com `EVENT_DELIVERY_MAX_ATTEMPTS` (10) a entrega vira `FAILED`, que não segura as próximas da mesma chave. Envelope inválido e `NonRetryableEventError` vão direto a `FAILED`;
   - `SIGTERM`: para de pegar entregas, espera as em andamento até o timeout e fecha as conexões.
6. **Subscriber** (`application/subscribers/`, ADR-0038) não tem classe base nem `processed_events`: faz efeitos no PG só via `UnitOfWork`, na transação da entrega. `Left` é falha retentável; um caso esperado sem efeito devolve `right`. Efeito fora do PG usa `eventId` como chave de idempotência.
7. **Projector** (`infra/persistence/mongodb/projectors/`, ADR-0038) estende uma de duas bases em `src/shared/infra/messaging/projection/`:
   - `StateProjector`: relê o estado da chave no PG do módulo (e em Facades, se preciso) e faz `replaceOne` com upsert, ou `deleteOne` se o registro sumiu. A `orderingKey` é a chave do documento projetado;
   - `AppendProjector`: logs, `updateOne({ _id: eventId }, { $setOnInsert }, { upsert: true })`.

   Somem `_processedEventIds`, `_aggregateVersions`, a guarda `>=` e o tombstone.
8. **Contratos:** Zod com `defineIntegrationEventContract`, envelope do ADR-0019 e semântica do ADR-0023 continuam. Saem Schema Registry, *framing*, `KAFKA_TOPIC_PREFIX` e `.dlq`. O handler aceita `schemaVersion` anteriores do mesmo `.vN`; um teste de snapshot do JSON Schema por `(eventName, schemaVersion)` pega mudanças acidentais.
9. **Operação:** linha canônica `event.delivery.completed|failed|dead` (ADR-0013); span CONSUMER filho do `traceparent`; métricas `event_deliveries_pending`, `event_delivery_oldest_pending_age_seconds`, `event_deliveries_failed` e `event_delivery_duration_seconds` por consumidor; limpeza do Outbox em lote; `pnpm events:redrive` volta uma entrega `FAILED` para `PENDING`. `RUN_WORKERS_IN_API=true` em desenvolvimento.

## Consequências

- **Positivas:**
  - nenhum serviço de mensageria: `pnpm infra:up` volta a subir só o `core`;
  - exatamente uma vez para efeitos no PG e idempotência estrutural no Mongo, sem tabelas de deduplicação;
  - leitura imediata nos testes: `drainEventDeliveries()` processa a fila de forma determinística;
  - specs dos módulos mais simples (projectors relendo estado, subscribers sem classe base).
- **Negativas / trade-offs aceitos:**
  - a fila usa o PostgreSQL principal (estimativa: ~9 operações pequenas por evento com 3 consumidores); acompanhar idade da fila e linhas mortas;
  - código de fila próprio, crítico, concentrado na T4.11a com testes de concorrência;
  - sem consumidores fora da aplicação nem replay nativo; um consumidor novo só recebe eventos gravados depois que a versão nova escreve (reconstrução de view via `StateProjector` a partir do PG);
  - uma view alimentada por chaves de ordenação diferentes pode receber uma gravação atrasada: uma chave por documento, guarda de versão só onde for inevitável;
  - `NOTIFY` em todo commit vira gargalo só na casa dos milhares de commits por segundo; a saída é ronda curta sem `NOTIFY`.
- **Ações decorrentes:**
  - ✅ No aceite (T4.07a): status dos ADRs substituídos e complementados, índice, `AGENTS.md` (raiz e pastas), ROADMAP da F4, tasks canceladas removidas, T4.03a revisada e notas nos docs de arquitetura.
  - T4.07b: reescrever [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) e atualizar os demais docs de arquitetura, catálogo, glossário, specs e PRDs.
  - T4.08–T4.14: remover o Kafka e implementar a fila, conforme o [ROADMAP](../roadmap/ROADMAP.md).

## Regras para a IA

1. Integration Event só nasce por `uow.addIntegrationEvent`; ninguém lê nem grava `event_deliveries` fora de `src/shared/infra/messaging/` e do `PrismaUnitOfWork`, e ninguém importa cliente Kafka.
2. Consumidor = `@IntegrationEventConsumer({ name: "<ctx>.<nome-kebab>" })` + `@OnIntegrationEvent(contract)`; o nome é persistido, renomear exige migration.
3. Subscriber faz efeitos no PostgreSQL só via `UnitOfWork`; não crie `processed_events` nem classe base de subscriber.
4. Projector de view estende `StateProjector` (relê o estado; `orderingKey` = chave do documento) e de log estende `AppendProjector` (`_id = eventId`); nunca `$inc` ou `$set` parcial derivado do payload do evento.
5. `LISTEN` só na conexão `pg` do listener em `src/shared/infra/messaging/`; nunca pelo Prisma.
