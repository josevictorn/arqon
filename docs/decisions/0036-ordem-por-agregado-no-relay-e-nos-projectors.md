# ADR-0036: Garantir a ordem por agregado no Outbox Relay e guardar a versão por agregado nos projectors

- **Status:** Substituído por [ADR-0039](./0039-entrega-de-integration-events-por-fila-no-postgres.md) (ordem por `ordering_key` no claim da entrega; sem guarda `>=` nem tombstone)
- **Data:** 2026-12-22
- **Aceito em:** 2026-12-23
- **Decisores:** José Victor
- **Tasks relacionadas:** T4.03b, T4.05a, T4.06
- **Docs afetados:** [ADR-0007](./0007-outbox-relay.md) (complementa), [ADR-0008](./0008-idempotencia-de-consumers.md) (complementa), [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) §5.4 e §5.6, [docs/modules/iam/spec.md](../modules/iam/spec.md) §3.3 (`deleteOne` do `UserProfileProjector`)

## Contexto

O [ADR-0007](./0007-outbox-relay.md) promete ordem estrita por agregado porque a `key` da mensagem é o `aggregateId`. Isso só vale se o relay **entregar ao Kafka** os eventos de um agregado na ordem certa, e o desenho atual não garante isso:

1. **Retry com backoff:** se a publicação do `v2` de um agregado falha, ele é reagendado (`next_attempt_at`) e o `v3` do mesmo agregado sai no ciclo seguinte, antes dele.
2. **Várias instâncias do relay:** com `FOR UPDATE SKIP LOCKED`, a instância A pode travar o `v2` enquanto a instância B pega o `v3` do mesmo agregado e publica primeiro.
3. **Retries internos do producer:** sem `enable.idempotence`, o `librdkafka` pode reordenar mensagens da mesma partição ao repetir um envio.

Do lado do consumo, o §5.4 de [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) pede que o projector "valide se o evento é mais recente que a versão do documento", mas o [ADR-0008](./0008-idempotencia-de-consumers.md) só define a deduplicação por `_processedEventIds`. Faltam três definições:

- **Views alimentadas por vários agregados:** a `billing_overview_views` (chave `organizationId`) recebe eventos de `Subscription`, `Invoice` e `Membership`. Um único campo `version` no documento não compara versões de agregados diferentes.
- **Eventos da mesma transação:** pelo [ADR-0030](./0030-contrato-do-unit-of-work.md), todos os Integration Events de um agregado salvos na mesma transação levam o mesmo `aggregateVersion` (a versão após o save). Uma guarda `incoming > stored` descartaria o segundo.
- **Remoção:** o `UserProfileProjector` faz `deleteOne` em `iam.user.anonymized.v1` (spec do `iam`, §3.3). Uma reentrega posterior de `iam.user.registered.v1` recriaria a view por upsert, porque o documento e o seu estado de idempotência sumiram.

## Opções consideradas

### Opção A — Cabeça de fila por agregado no relay + producer idempotente + guarda de versão por agregado no projector
- **Relay:** a query de drenagem só devolve o evento mais antigo **não publicado** de cada agregado. No máximo um evento por agregado fica em voo, e o próximo só sai depois que o anterior vira `PUBLISHED`.
- **Producer:** `enable.idempotence=true` (implica `acks=all`), que preserva a ordem por partição mesmo com retries internos.
- **Projector:** o documento guarda `_aggregateVersions: { [aggregateId]: number }`. O update só aplica se `eventId ∉ _processedEventIds` **e** `aggregateVersion >=` versão guardada daquele agregado. A igualdade é permitida, para aceitar vários eventos da mesma transação.
- ✅ Ordem por agregado de verdade, com várias instâncias do relay e com retries.
- ✅ Funciona em views cross-aggregate e cross-module.
- ✅ Agregados diferentes continuam em paralelo (o lote tem até `OUTBOX_BATCH_SIZE` agregados distintos).
- ❌ Um agregado com N eventos na mesma transação precisa de N ciclos de drenagem (alguns milissegundos a mais).
- ❌ Um evento `FAILED` bloqueia **o seu agregado** até alguém intervir (os outros agregados seguem).
- ❌ O mapa `_aggregateVersions` cresce com o número de agregados que alimentam o documento (cerca de 50 bytes por agregado).

### Opção B — Aceitar a desordem e exigir projectors comutativos
- ✅ Relay mais simples e com mais vazão.
- ❌ Todo `$set` vira "último a chegar vence", e um evento atrasado sobrescreve o estado novo.
- ❌ Empurra para cada projector a obrigação de ser comutativo, que é difícil de revisar e de testar.

### Opção C — Uma única instância ativa do relay (lock de líder), publicando em série
- ✅ Ordem global trivial.
- ❌ Uma falha trava toda a fila, não só o agregado.
- ❌ Sem escala horizontal do relay; o lock de líder exige mais infraestrutura.

## Decisão

**Opção A, aceita em 2026-12-23** conforme a recomendação. É a única que cumpre a promessa de ordem do ADR-0007 sem abrir mão de várias instâncias do relay. O bloqueio fica restrito ao agregado com problema, e o custo de alguns ciclos a mais por agregado é desprezível perto da latência do Kafka.

1. **Query de drenagem** (complementa a do ADR-0007, item 2):
   ```sql
   SELECT o.* FROM outbox_events o
   WHERE o.status = 'PENDING' AND o.next_attempt_at <= NOW()
     AND NOT EXISTS (
       SELECT 1 FROM outbox_events p
       WHERE p.aggregate_id = o.aggregate_id
         AND p.status <> 'PUBLISHED'
         AND (p.occurred_at, p.id) < (o.occurred_at, o.id)
     )
   ORDER BY o.occurred_at, o.id
   LIMIT $batch
   FOR UPDATE SKIP LOCKED
   ```
   O desempate por `id` usa o UUIDv7 monotônico ([ADR-0027](./0027-uuidv7-com-biblioteca-uuid.md)) para eventos com o mesmo `occurred_at`. A migration cria o índice parcial `(aggregate_id, occurred_at, id) WHERE status <> 'PUBLISHED'`.
2. **Um `FAILED` bloqueia o seu agregado**, e só ele. A recuperação é manual (corrigir a causa e voltar a linha para `PENDING`). A métrica `outbox_failed_events_total` e o log `error` do ADR-0007 servem de alerta.
3. **Producer idempotente** (`enable.idempotence=true`) em todo producer do relay.
4. **Guarda no `BaseProjector`**: o filtro do `updateOne` exige `_processedEventIds: { $ne: eventId }` e `_aggregateVersions.<aggregateId>` ausente ou `<= aggregateVersion`. O update grava `$max: { "_aggregateVersions.<aggregateId>": aggregateVersion }` junto com o `$push` limitado do ADR-0008. Um evento barrado pela guarda resulta em `skipped`, logado como `kafka.event.skipped_idempotent` com `reason: "duplicate" | "stale"`.
5. **Remoção vira tombstone:** em vez de `deleteOne`, o projector reduz o documento a `{ _id, _deleted: true, _deletedAt, _aggregateVersions, _processedEventIds }`. Assim uma reentrega antiga é barrada pela guarda. Queries ignoram tombstones (filtro `_deleted: { $ne: true }`). O tombstone guarda só ids, o que atende LGPD/GDPR. Uma limpeza física (TTL) pode ser adicionada por view.


## Consequências

- **Positivas:** ordem por agregado de ponta a ponta (relay → Kafka → projector); projectors podem usar `$set` sem medo de evento atrasado; o teste "fora de ordem por `aggregateVersion`" exigido no `test/AGENTS.md` ganha uma semântica definida.
- **Negativas / trade-offs aceitos:** latência extra para agregados com vários eventos por transação; um agregado fica parado enquanto tiver um evento `FAILED`; campos internos `_aggregateVersions`, `_processedEventIds` e `_deleted` em toda view.
- **Ações decorrentes:**
  - T4.03b: query, índice parcial e producer idempotente.
  - T4.05a: guarda de versão, tombstone e projeção que esconde os campos internos nas queries.
  - ✅ Feito no aceite: §5.4 e diagrama do §5.6 de [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md), linha `anonymized` do `UserProfileProjector` na spec do `iam` (tombstone no lugar de `deleteOne`), ADRs 0007 e 0008 marcados como "complementado por 0036" e regra no `AGENTS.md` e no `test/AGENTS.md`.

## Regras para a IA

1. A query de drenagem do relay nunca devolve um evento de um agregado que tenha outro evento anterior não publicado (`status <> 'PUBLISHED'`).
2. Todo producer do relay roda com `enable.idempotence=true`.
3. Nenhum projector compara `aggregateVersion` com `>`: a guarda é `>=` por agregado (`_aggregateVersions.<aggregateId>`), sempre junto com a deduplicação por `eventId`.
4. Projector nunca faz `deleteOne` numa view: a remoção é o tombstone do `BaseProjector`.
5. Query de read model sempre exclui tombstones e nunca devolve campos que começam com `_` (exceto `_id`).
