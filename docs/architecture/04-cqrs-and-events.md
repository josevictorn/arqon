> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

> ⚠️ **Mensageria substituída pelo [ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md) (2026-12-29):** os Integration Events são entregues por uma fila no PostgreSQL (`event_deliveries`), sem Kafka, Schema Registry, consumer groups nem `.dlq`; os projectors releem o estado (`StateProjector` / `AppendProjector`). Onde este texto falar de Kafka, relay ou deduplicação de consumidores, vale o ADR. A reescrita deste doc é a T4.07b.

# 5. CQRS Poliglota Real & Comunicação Orientada a Eventos

Para garantir **alta escalabilidade real** e **retirar 100% da carga de leitura do banco de dados transacional**, este boilerplate não utiliza um "CQRS apenas de pastas" batendo no mesmo banco: ele implementa **CQRS Poliglota com separação física de bancos de dados**.

## 5.1. Divisão de Responsabilidades: PostgreSQL (Write) vs. MongoDB (Read)

| Aspecto | **Command Side (`PostgreSQL 16 + Prisma`)** | **Query Side (`MongoDB 7 + Driver Nativo`)** |
| :--- | :--- | :--- |
| **Objetivo Principal** | Garantir integridade transacional (ACID), invariantes de domínio e consistência forte. | Entregar leituras (`GET`) em `~1-3ms` com zero `JOIN`, suportando filtros ricos, ordenação dinâmica e agregações. |
| **Modelagem de Dados** | **3ª Forma Normal (3NF)**: Tabelas relacionais (`organizations`, `subscriptions`, `plans`, `invoices`, `outbox_events`). | **Query-First / Documentos Desnormalizados**: Collections como `billing_overview_views` e `organization_members_views` já no formato JSON exato da UI. |
| **Fluxo de Código** | `Controller` → `Command` → `AggregateRoot` → `PrismaRepository` + `UnitOfWork` (Salva entidade + `OutboxEvent`). | `Controller` → `Query` → `MongoReadRepository` (Busca direta por `_id` ou índice composto, sem instanciar Entidades). |
| **Atualização de Dados** | Síncrona dentro da transação ACID do PostgreSQL. | Assíncrona (milissegundos depois) via **Projectors** que escutam o **Apache Kafka** e executam `$set`, `$inc`, `$push`. |

## 5.2. Fluxo Completo: Command (Postgres) → Outbox/Kafka → Projector → Query (MongoDB)

```mermaid
sequenceDiagram
    autonumber
    participant UI as Cliente (Frontend)
    participant Cmd as Command UseCase
    participant PG as PostgreSQL (Write DB)
    participant Relay as OutboxRelayWorker
    participant Kafka as Apache Kafka
    participant Proj as Mongo Projector
    participant Mongo as MongoDB (Read DB)
    participant Qry as Query UseCase

    Note over UI,PG: 1. WRITE SIDE — Consistência Transacional Forte (ACID)
    UI->>Cmd: POST /subscriptions (ou Webhook de Fatura Paga)
    Cmd->>PG: BEGIN TRANSACTION (PrismaUnitOfWork)
    Cmd->>PG: Salva Subscription/Invoice normalizada
    Cmd->>PG: INSERT INTO outbox_events (billing.invoice.paid.v1)
    Cmd->>PG: COMMIT
    Cmd-->>UI: 201 Created / 200 OK

    Note over PG,Mongo: 2. PROJECTION PIPELINE — Desnormalização Assíncrona
    Relay->>PG: Lê eventos PENDING (FOR UPDATE SKIP LOCKED)
    Relay->>Kafka: Publica evento validado no Schema Registry
    Kafka->>Proj: Entrega evento ao BillingOverviewProjector
    Proj->>Mongo: Verifica idempotência + updateOne ($set, $inc, $push + $slice)
    Mongo-->>Proj: View atualizada em O(1)

    Note over UI,Qry: 3. READ SIDE — Leitura O(1) sem tocar no PostgreSQL
    UI->>Qry: GET /organizations/:id/billing-overview
    Qry->>Mongo: db.billing_overview_views.findOne({ _id: orgId })
    Mongo-->>Qry: Retorna Documento JSON pré-computado (~1ms)
    Qry-->>UI: 200 OK (ReadModel pronto)
```

## 5.3. Exemplo Prático de Projector + Read Model no MongoDB

Em vez de executar `JOIN` entre 4 tabelas no PostgreSQL a cada abertura de dashboard, o documento na collection `billing_overview_views` do MongoDB já armazena a visão consolidada:

```typescript
// src/modules/billing/application/read-models/billing-overview.read-model.ts
export interface BillingOverviewReadModel {
  _id: string // organizationId
  organizationName: string
  plan: {
    id: string
    name: string
    priceCents: number
    currency: string
    maxMembers: number
  }
  usage: {
    currentMembers: number
    storageUsedMb: number
  }
  subscriptionStatus: 'ACTIVE' | 'TRIALING' | 'PAST_DUE' | 'CANCELED'
  currentPeriodEnd: Date
  recentInvoices: Array<{
    id: string
    amountCents: number
    status: 'PAID' | 'OPEN' | 'FAILED'
    paidAt: Date | null
  }>
  version: number
  updatedAt: Date
}
```

Os **Projectors** reagem aos eventos do Kafka de **qualquer módulo** e aplicam mutações atômicas cirúrgicas no documento do MongoDB. Eles ficam em `infra/persistence/mongodb/projectors/` do módulo, estendem `BaseProjector` e assinam os tópicos por decorator ([ADR-0038](../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md)). O helper `project` acrescenta a idempotência e a guarda de versão por agregado ([ADR-0008](../decisions/0008-idempotencia-de-consumers.md), [ADR-0036](../decisions/0036-ordem-por-agregado-no-relay-e-nos-projectors.md)); nunca chame `updateOne` direto na collection. A API exata do `BaseProjector` é definida na T4.05a:

```typescript
// src/modules/billing/infra/persistence/mongodb/projectors/billing-overview.projector.ts
@Injectable()
@IntegrationEventConsumer({ name: 'billing-overview-projector' }) // grupo <APP_SLUG>.billing-overview-projector (ADR-0037)
export class BillingOverviewProjector extends BaseProjector {
  // Quando um novo membro aceita convite no módulo Tenancy (Cross-Module Projection!)
  @OnIntegrationEvent(memberAcceptedV1)
  onMemberAccepted(event: MemberAcceptedV1): Promise<ConsumerOutcome> {
    return this.project<BillingOverviewView>('billing_overview_views', {
      id: event.payload.organizationId,
      event, // eventId + aggregateId/aggregateVersion para a guarda
      update: { $inc: { 'usage.currentMembers': 1 } },
    })
  }

  // Quando uma fatura é paga no módulo Billing
  @OnIntegrationEvent(invoicePaidV1)
  onInvoicePaid(event: InvoicePaidV1): Promise<ConsumerOutcome> {
    return this.project<BillingOverviewView>('billing_overview_views', {
      id: event.payload.organizationId,
      event,
      update: {
        $set: { subscriptionStatus: 'ACTIVE' },
        $push: {
          recentInvoices: {
            $each: [toInvoiceSummary(event.payload)],
            $position: 0,
            $slice: 5, // Mantém automaticamente apenas as 5 últimas faturas embutidas no documento!
          },
        },
      },
    })
  }
}
```

## 5.4. Tratamento de Consistência Eventual (`Read-Your-Own-Writes`)
Como a sincronização `PostgreSQL → Outbox → Kafka → MongoDB` leva tipicamente entre `30ms` e `150ms`, aplicamos 3 padrões para que o usuário nunca perceba atraso na interface:
1. **Retorno Enriquecido no Command**: Quando o usuário cria um recurso (`POST`), o próprio Command retorna o `id` e o resumo imediato para a UI atualizar seu estado local (*Optimistic UI*).
2. **Idempotência e ordem por agregado** ([ADR-0036](../decisions/0036-ordem-por-agregado-no-relay-e-nos-projectors.md)): o relay publica no máximo um evento por agregado de cada vez, então o Kafka recebe os eventos de cada agregado em ordem. O `BaseProjector` aplica um evento só se o `eventId` não estiver em `_processedEventIds` **e** o `aggregateVersion` for `>=` à versão guardada daquele agregado em `_aggregateVersions.<aggregateId>` (a igualdade aceita vários eventos da mesma transação). Remoção de view é tombstone (`_deleted: true`), nunca `deleteOne`, e queries ignoram tombstones e campos que começam com `_`.
3. **Rebuild de Views (Replayability)**: Como o PostgreSQL é a fonte da verdade e o Kafka retém os eventos, qualquer View do MongoDB pode ser recriada do zero ou ter novos campos adicionados a qualquer momento sem perda de dados.

---

## 5.5. Comunicação Síncrona entre Módulos no Write Side: `Facade Pattern`
Usado durante a execução de um **Command** quando o **Módulo A** precisa validar uma regra síncrona no **Módulo B** imediatamente antes de persistir no PostgreSQL.
- **Onde fica o contrato?** Em `src/shared/contracts/facades/<modulo>.facade.contract.ts`. Isso impede referências circulares entre módulos.
- **O que a Facade retorna?** Apenas **DTOs planos (primitivos)**, nunca Entidades de Domínio.

```typescript
// src/shared/contracts/facades/billing.facade.contract.ts
export interface QuotaCheckResultDTO {
  allowed: boolean
  limit: number
  currentUsage: number
  planName: string
}

export abstract class BillingFacadeContract {
  abstract checkFeatureQuota(params: {
    organizationId: string
    featureKey: 'max_members' | 'max_storage_mb'
    currentUsage: number
  }): Promise<QuotaCheckResultDTO>
}
```

## 5.6. Arquitetura Híbrida de Eventos (Domain Events vs. Integration Events)

Utilizamos dois níveis de eventos com responsabilidades distintas:

| Tipo de Evento | Escopo | Transporte | Quando usar? |
| :--- | :--- | :--- | :--- |
| **1. Domain Event** | **Intra-módulo** (Dentro do mesmo Bounded Context) | Em memória: o agregado guarda os eventos e o `UnitOfWork` os entrega via `DomainEventDispatcher` (instância, sem estado global — ver [ADR-0025](../decisions/0025-dispatcher-de-domain-events-por-instancia.md)) dentro da mesma transação do PostgreSQL. | Quando uma alteração em um Agregado precisa acionar uma regra imediata no **mesmo módulo** na mesma transação ACID. |
| **2. Integration Event** | **Inter-módulos**, **Projectors MongoDB** e **Sistemas Externos** | **Tabela Outbox (PostgreSQL)** → **Outbox Relay Worker** → **Apache Kafka** (com Schema Registry). | Para alimentar os **Projectors do MongoDB (CQRS Read Side)** e acionar outros módulos (`notifications`, `audit`, `billing`) de forma desacoplada e resiliente. |

### Contrato do `UnitOfWork` ([ADR-0030](../decisions/0030-contrato-do-unit-of-work.md))

Todo Command que altera agregado roda dentro de `uow.execute`. O contrato fica em `src/shared/application/unit-of-work.ts`, e o `PrismaUnitOfWork` em `src/shared/infra/database/prisma/`.

```ts
abstract class UnitOfWork {
  execute<L, R>(work: () => Promise<Either<L, R>>): Promise<Either<L | ConcurrencyError, R>>;
  track(aggregate: AggregateRoot<unknown>): void;
  addIntegrationEvent(contract, { aggregateId, aggregateVersion, payload }): void;
}

// Command
return this.uow.execute(async () => {
  const member = Member.invite(input);          // registra Domain Events
  await this.members.save(member);              // usa o tx via PrismaService.client
  this.uow.track(member);
  this.uow.addIntegrationEvent(memberInvitedV1, {
    aggregateId: member.id.toString(),
    aggregateVersion: member.version + 1,       // a versão que o save grava
    payload: { memberId: member.id.toString() },
  });
  return right({ id: member.id.toString() });
});
```

Ordem fixa dentro da transação: `set_config` do tenant (ou `SYSTEM_BYPASS` para ator `SYSTEM`) → `work` → laço de dispatch dos Domain Events dos agregados rastreados (até 10 rodadas) → `INSERT` em `outbox_events` → um `pg_notify('outbox_new_event', '')` → `COMMIT`.

| Situação | Resultado |
| :--- | :--- |
| `work` devolve `Right` | commit, devolve o `Right` |
| `work` devolve `Left` | rollback, devolve o mesmo `Left` |
| Repositório lança `OptimisticLockException` | rollback, `left(ConcurrencyError)` (`409`) |
| Outra exceção (inclusive handler que falha ou payload fora do contrato) | rollback, relança |
| `execute` aninhado | junta-se à transação externa; `Left`/exceção interna marca *rollback-only*, e o externo que devolve `Right` recebe `UnitOfWorkRollbackOnlyError` |

### Fluxo de Resiliência do Transactional Outbox + Kafka + DLQ

```mermaid
sequenceDiagram
    autonumber
    participant UC as Command UseCase (Tenancy)
    participant UoW as PrismaUnitOfWork
    participant DB as PostgreSQL (Tabelas + Outbox)
    participant Relay as OutboxRelayWorker
    participant SR as Schema Registry
    participant Kafka as Apache Kafka
    participant Cons as Consumer / Projector (MongoDB & Notifications)
    participant DLQ as Kafka DLQ Topic

    UC->>UoW: uow.execute(save Member + track + addIntegrationEvent)
    UoW->>DB: BEGIN TRANSACTION + set_config('app.current_tenant_id', …, true)
    UoW->>DB: INSERT INTO members ...
    UoW->>DB: INSERT INTO outbox_events (topic, version, payload, status='PENDING') + pg_notify('outbox_new_event')
    UoW->>DB: COMMIT
    
    DB-->>Relay: NOTIFY outbox_new_event (ou Fallback Polling a cada 60s — ver ADR-0007)
    loop Drena lotes até esvaziar a fila
        Relay->>DB: SELECT … WHERE status='PENDING' AND next_attempt_at <= NOW() AND sem evento anterior não publicado do mesmo agregado (ADR-0036) FOR UPDATE SKIP LOCKED
        Relay->>SR: Valida e serializa payload ( ex: tenancy.member.invited.v1 )
        Relay->>Kafka: Publica mensagem (key=aggregateId) com headers (traceparent, eventId, version)
        Relay->>DB: UPDATE outbox_events SET status='PUBLISHED', published_at=NOW()
    end

    Kafka->>Cons: Entrega evento ao grupo <APP_SLUG>.<consumerName> (um grupo por consumidor — ADR-0037)
    alt Processamento com Sucesso (Idempotência co-localizada — ver ADR-0008)
        Cons->>DB: Projectors: updateOne atômico com _processedEventIds no Mongo | Subscribers: processed_events na mesma tx do PG
        Cons->>Kafka: Commit Offset
    else Falha após N retries em processo (backoff + jitter, partição aguarda) ou mensagem inválida (sem retry)
        Cons->>DLQ: Mensagem original byte a byte + headers dlq-* em tenancy.member.invited.v1.dlq (stack só no log kafka.event.dlq)
        Cons->>Kafka: Commit Offset após o ack da DLQ
    end
```

Regras do consumo ([ADR-0037](../decisions/0037-topologia-de-consumo-kafka-grupo-por-consumidor-retry-e-dlq.md)): um consumer group por projector/subscriber (`<APP_SLUG>.<consumerName>`, começando do início do tópico); retry em processo, sem tópicos `.retry.N`; bytes sem *framing*, schema desconhecido, envelope fora do contrato e `NonRetryableMessageError` vão direto para a DLQ; o `Left` de um use case num subscriber é resultado de negócio (rollback + commit do offset, sem retry); o handler roda como `SYSTEM` com `tenantId` e `correlationId` do envelope.

### Versionamento de Eventos e Schema Registry
- Todo tópico segue a convenção: `<bounded-context>.<aggregate>.<action>.v<version>` (ex: `billing.subscription.paid.v1`).
- Mudanças quebradoras (*breaking changes*) no contrato do evento exigem a criação de uma nova versão (`v2`), mantendo o publicador emitindo `v1` e `v2` durante o período de transição.
- Mudanças compatíveis (`BACKWARD`) ficam no mesmo tópico e incrementam o campo `schemaVersion` do envelope, que recomeça em `1` a cada novo `.vN` (ver [ADR-0023](../decisions/0023-semantica-de-schema-version.md)).
- Todo consumidor e projector implementa **Idempotência** verificando o `eventId` (UUIDv7) antes de aplicar efeitos colaterais.

