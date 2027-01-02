> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

# 5. CQRS Poliglota Real & Comunicação Orientada a Eventos

Para garantir **alta escalabilidade real** e **retirar 100% da carga de leitura do banco de dados transacional**, este boilerplate não utiliza um "CQRS apenas de pastas" batendo no mesmo banco: ele implementa **CQRS Poliglota com separação física de bancos de dados**.

Os Integration Events vão da escrita aos consumidores por uma **fila de entregas no próprio PostgreSQL** ([ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md)), sem broker.

> **Estado da implementação:** o Outbox, a fila, o worker e as bases de projector já existem. O caminho completo é provado por [event-pipeline.e2e-spec.ts](../../test/event-pipeline.e2e-spec.ts), com o módulo de exemplo de [test/support/example-module/](../../test/support/example-module/).

## 5.1. Divisão de Responsabilidades: PostgreSQL (Write) vs. MongoDB (Read)

| Aspecto | **Command Side (`PostgreSQL 17 + Prisma`)** | **Query Side (`MongoDB 8 + Driver Nativo`)** |
| :--- | :--- | :--- |
| **Objetivo Principal** | Garantir integridade transacional (ACID), invariantes de domínio e consistência forte. | Entregar leituras (`GET`) em `~1-3ms` com zero `JOIN`, suportando filtros ricos, ordenação dinâmica e agregações. |
| **Modelagem de Dados** | **3ª Forma Normal (3NF)**: Tabelas relacionais (`organizations`, `subscriptions`, `plans`, `invoices`), mais as de infraestrutura `outbox_events` e `event_deliveries`. | **Query-First / Documentos Desnormalizados**: Collections como `billing_overview_views` e `organization_members_views` já no formato JSON exato da UI. |
| **Fluxo de Código** | `Controller` → `Command` → `AggregateRoot` → `PrismaRepository` + `UnitOfWork` (salva entidade + `OutboxEvent` + entregas). | `Controller` → `Query` → `MongoReadRepository` (Busca direta por `_id` ou índice composto, sem instanciar Entidades). |
| **Atualização de Dados** | Síncrona dentro da transação ACID do PostgreSQL. | Assíncrona, logo depois do commit, via **Projectors** que recebem a entrega, releem o estado no PostgreSQL e substituem o documento. |

## 5.2. Fluxo Completo: Command → Outbox + Entregas → Worker → Projector → Query

```mermaid
sequenceDiagram
    autonumber
    participant UI as Cliente (Frontend)
    participant Cmd as Command UseCase
    participant PG as PostgreSQL (Write DB + fila)
    participant Wrk as Worker de entregas
    participant Proj as BillingOverviewProjector
    participant Mongo as MongoDB (Read DB)
    participant Qry as Query UseCase

    Note over UI,PG: 1. WRITE SIDE — tudo numa transação (uow.execute)
    UI->>Cmd: Webhook de fatura paga
    Cmd->>PG: BEGIN
    Cmd->>PG: Salva Invoice / Subscription
    Cmd->>PG: INSERT outbox_events (billing.invoice.paid.v1)
    Cmd->>PG: INSERT event_deliveries (uma por consumidor)
    Cmd->>PG: pg_notify('outbox_new_event')
    Cmd->>PG: COMMIT
    Cmd-->>UI: 200 OK

    Note over PG,Mongo: 2. ENTREGA — uma transação por entrega
    PG-->>Wrk: NOTIFY (ou ronda periódica)
    Wrk->>PG: Claim com lease (FOR UPDATE SKIP LOCKED)
    Wrk->>PG: BEGIN
    Wrk->>Proj: handler(event, delivery)
    Proj->>PG: Relê o estado da chave
    Proj->>Mongo: replaceOne(_id = orderingKey, upsert)
    Wrk->>PG: DELETE da entrega (guardado por attempts)
    Wrk->>PG: COMMIT

    Note over UI,Qry: 3. READ SIDE — sem tocar no PostgreSQL
    UI->>Qry: GET /organizations/:id/billing-overview
    Qry->>Mongo: findOne(_id = orgId)
    Mongo-->>Qry: Documento pronto
    Qry-->>UI: 200 OK
```

Onde cada passo está no código:

| Passo | Código | No módulo de exemplo |
| :--- | :--- | :--- |
| Command, Outbox e entregas | [prisma-unit-of-work.ts](../../src/shared/infra/database/prisma/prisma-unit-of-work.ts) | [create-widget.command.ts](../../test/support/example-module/application/use-cases/commands/create-widget.command.ts) |
| `LISTEN` e ronda | [event-delivery.listener.ts](../../src/shared/infra/messaging/delivery/event-delivery.listener.ts), [event-delivery.worker.ts](../../src/shared/infra/messaging/delivery/event-delivery.worker.ts) | — |
| Claim, execução e conclusão | [event-delivery.queue.ts](../../src/shared/infra/messaging/delivery/event-delivery.queue.ts), [event-delivery.executor.ts](../../src/shared/infra/messaging/delivery/event-delivery.executor.ts) | — |
| Efeito no PostgreSQL | — | [example-widget-activity.subscriber.ts](../../test/support/example-module/application/subscribers/example-widget-activity.subscriber.ts) |
| View no MongoDB | [state-projector.ts](../../src/shared/infra/messaging/projection/state-projector.ts) | [example-widget.projector.ts](../../test/support/example-module/infra/persistence/mongodb/projectors/example-widget.projector.ts) |
| Query | — | [get-widget.query.ts](../../test/support/example-module/application/use-cases/queries/get-widget.query.ts) |

O ciclo de vida da entrega (ordem, falhas, retry) está no [§5.7](#57-fila-de-entregas-event_deliveries).

## 5.3. Projectors e Read Models no MongoDB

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
  updatedAt: Date
}
```

O projector fica em `infra/persistence/mongodb/projectors/` do módulo dono da view, declara os eventos que consome por decorator ([ADR-0038](../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md)) e estende uma de três bases de `src/shared/infra/messaging/projection/` ([ADR-0039, item 7](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md#decisão)):

| Base | Use para | Escrita no MongoDB | Por que é idempotente |
| :--- | :--- | :--- | :--- |
| `StateProjector` | View que mostra o **estado atual** | `replaceOne` com upsert, ou `deleteOne` se o registro sumiu | Relê o estado: repetir ou trocar a ordem dos eventos termina no mesmo documento |
| `GroupStateProjector` | View em que um evento afeta **vários documentos** de um grupo | O mesmo, para alguns ids ou o grupo inteiro, em lotes | Igual ao `StateProjector`; todo filtro inclui o grupo |
| `AppendProjector` | **Log** (uma linha por evento) | `updateOne({ _id: eventId }, { $setOnInsert }, { upsert: true })` | O `_id` é o `eventId`: a segunda gravação não altera nada |

O evento só avisa **que** algo mudou. Nunca aplique `$inc` ou `$set` parcial derivado do payload: uma entrega repetida contaria duas vezes.

### `StateProjector`

Código: [state-projector.ts](../../src/shared/infra/messaging/projection/state-projector.ts).

```typescript
// src/modules/billing/infra/persistence/mongodb/projectors/billing-overview.projector.ts
@Injectable()
@IntegrationEventConsumer({ name: 'billing.overview-projector' }) // nome persistido
export class BillingOverviewProjector extends StateProjector<BillingOverviewView> {
  protected readonly view = 'billing_overview_views'

  // O agregado do evento é a fatura, mas o documento é da organização: a chave precisa ser explícita.
  @OnIntegrationEvent(invoicePaidV1, { orderingKey: ({ payload }) => payload.organizationId })
  onInvoicePaid(_event: InvoicePaidV1, delivery: DeliveryInfo) {
    return this.refresh(delivery) // relê e substitui o documento de delivery.orderingKey
  }

  // Evento de outro módulo, mesma view, mesma chave.
  @OnIntegrationEvent(memberAcceptedV1, { orderingKey: ({ payload }) => payload.organizationId })
  onMemberAccepted(_event: MemberAcceptedV1, delivery: DeliveryInfo) {
    return this.refresh(delivery)
  }

  // null = o registro não existe mais, e a base apaga o documento.
  protected async loadState(organizationId: string): Promise<BillingOverviewView | null> {
    // Tabelas do próprio módulo pelo PrismaService.client; dado de outro módulo, só por Facade.
  }
}
```

- **`orderingKey` = chave do documento.** Todos os handlers que alimentam uma view usam a mesma chave; é ela que impede duas gravações concorrentes no mesmo documento. Se o evento afeta vários documentos, a chave é a do grupo dono deles (abaixo).
- **Uma view, um projector:** o `replaceOne` substitui o documento inteiro. Um projector pode ser dono de mais de uma view, se todas usarem a mesma chave.
- A escrita no MongoDB acontece durante a transação da entrega, mas não faz parte dela. Se o commit falhar depois do `replaceOne`, a entrega volta e o documento é relido e regravado.

### `GroupStateProjector`: eventos que afetam vários documentos ([ADR-0040](../decisions/0040-projector-com-varios-documentos-por-evento.md))

Código: [group-state-projector.ts](../../src/shared/infra/messaging/projection/group-state-projector.ts).

Marcar todas as notificações como lidas ou renomear uma organização afeta muitos documentos com uma só entrega. Nesse caso, a `orderingKey` é a chave do **grupo** dono dos documentos (`organizationId`, `recipientUserId`):

- Cada documento pertence a um único grupo e guarda o campo dele. Todos os handlers que o gravam usam essa chave, então duas entregas nunca gravam o mesmo documento em paralelo.
- O handler informa o que reler: alguns ids (`refreshDocuments`) ou o grupo inteiro (`refreshGroup`). A base substitui os documentos que existem no PostgreSQL e apaga os que sumiram. Grupos grandes são relidos em lotes.
- `refreshGroup` lê páginas ordenadas por `_id` e apaga, em cada intervalo, o que não veio. A ordem precisa ser a binária do MongoDB: `uuid` já a tem, `text` precisa de `COLLATE "C"`. Página fora de ordem lança erro.
- `removeGroup` apaga o grupo sem reler o PostgreSQL. Use só quando o próprio evento diz que nada pode sobrar (ex.: usuário anonimizado).
- Dado que muda por outra chave não é copiado para dentro do grupo: vai para uma view própria, e a query combina as duas. Ex.: `member_profile_views`, por `userId`, no `tenancy`.
- **Custo:** as entregas de um grupo andam em fila, e uma entrega em backoff segura as seguintes. Não emita um evento por documento para contornar isso.

### `AppendProjector`

Código: [append-projector.ts](../../src/shared/infra/messaging/projection/append-projector.ts).

```typescript
// src/modules/audit/infra/persistence/mongodb/projectors/personal-security-audit-log.projector.ts
@Injectable()
@IntegrationEventConsumer({ name: 'audit.personal-security-audit-log-projector' })
export class PersonalSecurityAuditLogProjector extends AppendProjector<SecurityAuditLogEntry> {
  protected readonly view = 'user_security_audit_logs_views'

  @OnIntegrationEvent(passwordChangedV1)
  onPasswordChanged(event: PasswordChangedV1) {
    return this.append(event, toSecurityLogEntry(event)) // _id = event.eventId
  }
}
```

Um `AppendProjector` também pode ter handlers de **manutenção**, que apagam (`erase`) ou mascaram (`mask`) logs já gravados (ex.: `iam.user.anonymized.v1` no `audit`). Eles são idempotentes e usam valores fixos ou relidos, nunca deltas. Se a chave da manutenção diferir da chave dos logs, a spec do módulo descreve a guarda ([ADR-0040](../decisions/0040-projector-com-varios-documentos-por-evento.md)).

## 5.4. Tratamento de Consistência Eventual (`Read-Your-Own-Writes`)

A view é atualizada depois do commit: normalmente em milissegundos, porque o `NOTIFY` acorda o worker, e no pior caso na próxima ronda. Três padrões evitam que o usuário perceba o atraso:

1. **Retorno Enriquecido no Command**: Quando o usuário cria um recurso (`POST`), o próprio Command retorna o `id` e o resumo imediato para a UI atualizar seu estado local (*Optimistic UI*).
2. **Convergência**: o `StateProjector` sempre grava o estado mais recente que leu, então uma view atrasada se corrige na entrega seguinte.
3. **Reconstrução de views**: o PostgreSQL é a fonte da verdade. Uma view de estado pode ser recriada relendo as chaves pelo `StateProjector` (T11.01). Não há replay de eventos antigos: o Outbox guarda só `OUTBOX_RETENTION_DAYS`, e um consumidor novo recebe apenas os eventos gravados depois que ele entra no ar.

---

## 5.5. Comunicação Síncrona entre Módulos no Write Side: `Facade Pattern`
Usado durante a execução de um **Command** quando o **Módulo A** precisa validar uma regra síncrona no **Módulo B** imediatamente antes de persistir no PostgreSQL.
- **Onde fica o contrato?** Em `src/shared/contracts/facades/<ctx>.facade.ts`. Isso impede referências circulares entre módulos.
- **O que a Facade retorna?** Apenas **DTOs planos (primitivos)**, nunca Entidades de Domínio.
- **Como injetar?** Pelo contrato, sem importar o módulo Nest do outro contexto: o `<ctx>.module.ts` que exporta a Facade é `@Global()` ([ADR-0049](../decisions/0049-injecao-de-facades-entre-modulos.md)).
- **O que a implementação pode usar?** Só os repositórios do próprio módulo; nunca Commands nem outras Facades.

```typescript
// src/shared/contracts/facades/billing.facade.ts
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
| **2. Integration Event** | **Inter-módulos** e **Projectors MongoDB** | **Outbox** + **`event_deliveries`** (PostgreSQL) → **worker de entregas**. | Para alimentar os **Projectors do MongoDB (CQRS Read Side)** e acionar outros módulos (`notifications`, `audit`, `billing`) de forma desacoplada e resiliente. |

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

Ordem fixa dentro da transação: `set_config` do tenant (ou `SYSTEM_BYPASS` para ator `SYSTEM`) → `work` → laço de dispatch dos Domain Events dos agregados rastreados (até 10 rodadas) → `INSERT` em `outbox_events` → uma linha em `event_deliveries` por consumidor → um `pg_notify('outbox_new_event', '')` → `COMMIT`. Evento sem consumidor grava só o Outbox e não notifica.

| Situação | Resultado |
| :--- | :--- |
| `work` devolve `Right` | commit, devolve o `Right` |
| `work` devolve `Left` | rollback, devolve o mesmo `Left` |
| Repositório lança `OptimisticLockException` | rollback, `left(ConcurrencyError)` (`409`) |
| Outra exceção (inclusive handler que falha, payload fora do contrato ou `orderingKey` inválida) | rollback, relança |
| `execute` aninhado | junta-se à transação externa; `Left`/exceção interna marca *rollback-only*, e o externo que devolve `Right` recebe `UnitOfWorkRollbackOnlyError` |

## 5.7. Fila de Entregas (`event_deliveries`)

> Schema na T4.09, fan-out na T4.10b, fila e worker na T4.11a–c, observabilidade e operação na T4.12a/b.

### Fan-out na escrita ([ADR-0039, item 3](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md#decisão))

O `outbox_events` é o **registro** dos eventos: guarda o envelope do [ADR-0019](../decisions/0019-envelope-integration-event.md) por `OUTBOX_RETENTION_DAYS` (padrão 7). O `event_deliveries` é a **fila**: uma linha por par (evento, consumidor), única por `(event_id, consumer)`.

No fechamento da transação, o `PrismaUnitOfWork` pergunta ao registro `IntegrationEventSubscriptions` quem consome cada evento e grava as entregas. O registro vem dos decorators, descobertos no boot, e é carregado na API (que grava) e no worker (que executa). As duas tabelas são de infraestrutura, sem RLS: o tenant viaja no envelope.

### Ciclo de vida de uma entrega ([ADR-0039, item 5](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md#decisão))

```mermaid
stateDiagram-v2
    [*] --> PENDING: fan-out no commit do Command
    PENDING --> PENDING: exceção, Left ou timeout (backoff)
    PENDING --> [*]: sucesso (linha apagada)
    PENDING --> FAILED: tentativas esgotadas ou erro não retentável
    FAILED --> PENDING: pnpm events:redrive
```

1. **Acordar:** o worker escuta `outbox_new_event` com `LISTEN` numa conexão `pg` dedicada (`DATABASE_LISTEN_URL`), porque o Prisma e o PgBouncer em modo *transaction* não suportam `LISTEN`. Uma ronda a cada `EVENT_WORKER_POLL_INTERVAL_MS` (5 s), no boot e na reconexão cobre avisos perdidos.
2. **Claim com *lease*:** pega uma entrega devida com `FOR UPDATE SKIP LOCKED`, só de consumidores que conhece. O próprio claim soma a tentativa e empurra `next_attempt_at` para depois do timeout. Se o processo morrer, o *lease* vence e a entrega volta a sair.
3. **Executar:** valida o envelope com o contrato, abre um `RequestContext` `SYSTEM` com `tenantId`, `correlationId` e `traceparent` do envelope, e roda o handler em `uow.execute()`, limitado por `EVENT_HANDLER_TIMEOUT_MS` (30 s).
4. **Concluir:** antes do commit, `DELETE … WHERE id = :id AND attempts = :attempts RETURNING id`. Zero linhas significa que o *lease* foi perdido para outro worker: rollback.
5. **Falhar:** rollback, `last_error` e nova tentativa com backoff exponencial e jitter (2 s a 10 min).

| Falha | Destino |
| :--- | :--- |
| Exceção, `Left` ou timeout | nova tentativa; `FAILED` ao chegar a `EVENT_DELIVERY_MAX_ATTEMPTS` (10) |
| Envelope fora do contrato | `FAILED` direto |
| `NonRetryableEventError` lançado pelo handler | `FAILED` direto |

### Ordem por chave ([ADR-0039, item 4 e 5](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md#decisão))

A ordem vale por `(consumer, ordering_key)`: uma entrega só sai se não houver outra `PENDING` mais antiga do mesmo par, inclusive em backoff. Chaves e consumidores diferentes andam em paralelo. A chave padrão é o `aggregateId`; o handler troca com `@OnIntegrationEvent(contract, { orderingKey })`. A função roda na escrita, então precisa ser pura, sem I/O.

Uma entrega `FAILED` **não** segura as próximas da mesma chave. Por isso, um redrive pode executar um evento depois de outros mais novos: o `StateProjector` não é afetado, e um subscriber precisa conferir o estado atual antes de agir.

### `FAILED` e redrive ([ADR-0039, item 9](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md#decisão))

Entregas `FAILED` ficam na tabela até alguém agir. Depois de corrigir a causa, `pnpm events:redrive` (T4.12b) devolve a entrega para `PENDING` e acorda o worker:

| Comando | Efeito |
|---|---|
| `pnpm events:redrive --id <deliveryId>` | Devolve uma entrega; sai com código 1 se ela não está `FAILED` |
| `pnpm events:redrive --consumer <nome>` | Devolve todas as `FAILED` do consumidor; avisa se ele não existe no código (a entrega ficaria `PENDING` para sempre) |
| `pnpm events:redrive --all` | Só mostra a contagem; `--all --yes` devolve todas |

O comando usa o build (`dist/`) e as mesmas variáveis de ambiente da API, com PostgreSQL, MongoDB e Redis no ar. A entrega volta com `attempts = 0`, ou seja, com todas as tentativas: se o defeito continua, ela volta a `FAILED` depois de `EVENT_DELIVERY_MAX_ATTEMPTS`. O `last_error` fica até a próxima falha. A entrega pode rodar depois de eventos mais novos da mesma chave, ou ao mesmo tempo que um deles já em andamento.

**Limpeza do Outbox:** no boot e a cada hora, cada worker apaga, em lotes de 1.000, os eventos com mais de `OUTBOX_RETENTION_DAYS`. Um evento que ainda tem entrega, `PENDING` ou `FAILED`, nunca é apagado. Logs, span e métricas: [09-observability.md](./09-observability.md).

### Onde roda

O worker é um processo próprio (`pnpm start:worker`). Em desenvolvimento, `RUN_WORKERS_IN_API=true` o executa dentro da API. O `WorkerAppModule` importa o `<ctx>.module.ts` de cada módulo, nunca o `<ctx>-http.module.ts`: os consumidores rodam no worker, e as rotas ficam só na API ([ADR-0041](../decisions/0041-modulo-http-separado-do-modulo-do-contexto.md)).

## 5.8. Subscribers de Integration Events ([ADR-0039, item 6](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md#decisão))

O subscriber executa regra de negócio em reação a um evento. Fica em `application/subscribers/`, sem classe base e sem importar `infra/`:

```typescript
// src/modules/billing/application/subscribers/on-organization-created.subscriber.ts
@Injectable()
@IntegrationEventConsumer({ name: 'billing.on-organization-created-subscriber' })
export class OnOrganizationCreatedSubscriber {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly subscriptions: SubscriptionsRepository,
  ) {}

  @OnIntegrationEvent(organizationCreatedV1)
  handle(event: OrganizationCreatedV1) {
    // Junta-se à transação da entrega: o efeito e o DELETE da entrega saem no mesmo commit.
    return this.uow.execute(async () => {
      const { organizationId } = event.payload
      if (await this.subscriptions.findByOrganizationId(organizationId)) {
        return right(undefined) // caso esperado sem efeito
      }
      const subscription = Subscription.startFree({ organizationId })
      await this.subscriptions.save(subscription)
      this.uow.track(subscription)
      return right(undefined)
    })
  }
}
```

- **Efeito no PostgreSQL:** só via `UnitOfWork`. Como divide o commit com a conclusão da entrega, acontece **exatamente uma vez**, sem tabela de deduplicação.
- **`Left` é falha retentável.** Um caso esperado sem efeito devolve `right`; um erro sem conserto lança `NonRetryableEventError`.
- **Efeito fora do PostgreSQL** (e-mail, gateway de pagamento): pode se repetir se o processo cair antes do commit. Use o `eventId` como chave de idempotência no destino.

## 5.9. Versionamento de Contratos ([ADR-0039, item 8](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md#decisão))

- O nome do evento segue `<bounded-context>.<aggregate>.<action>.v<version>` (ex.: `billing.invoice.paid.v1`). O contrato é declarado uma vez, em Zod, com `defineIntegrationEventContract` (ver o [catálogo](../events/catalog.md)).
- **Mudança incompatível** = novo `.vN`. O produtor emite as duas versões durante a transição.
- **Mudança compatível** = mesmo nome, `schemaVersion` + 1. O campo recomeça em `1` a cada novo `.vN` ([ADR-0023](../decisions/0023-semantica-de-schema-version.md)). O handler aceita as `schemaVersion` anteriores do mesmo `.vN`, porque a fila pode ter eventos gravados antes do deploy.
- **Mudança acidental:** um teste de snapshot compara o JSON Schema de cada `(eventName, schemaVersion)` com o arquivo versionado em `src/shared/contracts/events/__schemas__/`. Contrato novo ou revisão nova: `UPDATE_EVENT_SCHEMAS=1 pnpm test:unit` gera o arquivo, que entra no mesmo PR. O comando também sobrescreve um arquivo divergente: se o diff altera um arquivo já existente, o `schemaVersion` não subiu.

## 5.10. O que não existe mais

O [ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md) substituiu o desenho anterior. Se encontrar estas peças em ADRs antigos ou no histórico, não as recrie:

| Não existe mais | No lugar |
| :--- | :--- |
| Kafka/Redpanda, tópicos, partições e consumer groups | `event_deliveries`, com uma linha por consumidor |
| Outbox Relay | Fan-out no `PrismaUnitOfWork` |
| Schema Registry | Contratos Zod + snapshot de JSON Schema |
| DLQ (`.dlq`) | Status `FAILED` + `pnpm events:redrive` |
| `processed_events` e `BaseSubscriber` | Efeito e conclusão da entrega no mesmo commit |
| `BaseProjector`, `_processedEventIds`, `_aggregateVersions` (guarda de versão) e tombstone | `StateProjector` e `AppendProjector` |
