> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

# 4. Anatomia Interna de Cada Módulo de Negócio (`src/modules/<contexto>`)

Todo módulo dentro de `src/modules/` segue exatamente a mesma estrutura interna previsível, separando fisicamente o lado de escrita (**PostgreSQL/Prisma**) do lado de leitura (**MongoDB Views**):

```text
src/modules/billing/
├── domain/                                      # O QUE O NEGÓCIO É (100% puro, sem I/O)
│   ├── entities/                                # AggregateRoots e Entities (Subscription, Plan, Invoice)
│   ├── value-objects/                           # Imutáveis com validação (Money, BillingPeriod, CouponCode)
│   ├── events/                                  # Domain Events internos (InvoiceCreatedDomainEvent)
│   ├── factories/                               # Criação complexa (SubscriptionDomainFactory)
│   ├── services/                                # Lógica entre 2+ entidades (ProrationCalculatorDomainService)
│   └── errors/                                  # Erros de negócio (PlanQuotaExceededError, InvalidCouponError)
│
├── application/                                 # O QUE O SISTEMA FAZ (Orquestração CQRS)
│   ├── repositories/                            # Contratos de Escrita (SubscriptionsRepository) e Leitura (BillingReadRepository)
│   ├── read-models/                             # Tipagens dos Documentos/Views de Leitura (BillingOverviewReadModel)
│   ├── facades/                                 # Implementação do BillingFacadeContract
│   ├── use-cases/
│   │   ├── commands/                            # Escrita no PostgreSQL (create-subscription, cancel-subscription)
│   │   └── queries/                             # Leitura no MongoDB (get-billing-overview.query.ts)
│   ├── subscribers/                             # Handlers de Domain Events e de Integration Events de negócio (sem classe base)
│   └── policies/                                # Definições CASL específicas do módulo (BillingAbility)
│
├── infra/                                       # DETALHES TÉCNICOS DO MÓDULO
│   ├── jobs/                                    # Jobs periódicos (estendem PeriodicJob e só chamam um Command), se houver
│   └── persistence/
│       ├── prisma/                              # WRITE SIDE (PostgreSQL)
│       │   ├── repositories/                    # PrismaSubscriptionsRepository
│       │   └── mappers/                         # PrismaSubscriptionMapper (toDomain / toPrisma)
│       └── mongodb/                             # READ SIDE (MongoDB Views Desnormalizadas)
│           ├── repositories/                    # MongoBillingReadRepository
│           ├── projectors/                      # Evento -> view no MongoDB (billing-overview.projector.ts, estendem StateProjector, GroupStateProjector ou AppendProjector)
│           └── schemas/                         # Índices e validação da collection (billing_overview_views)
│
├── presentation/                                # PORTA DE ENTRADA (HTTP / Webhooks)
│   ├── http/
│   │   ├── controllers/                         # CreateSubscriptionController, GetBillingOverviewController
│   │   ├── dtos/                                # Zod Schemas + createZodDto (nestjs-zod)
│   │   └── presenters/                          # SubscriptionPresenter (toHTTP)
│
├── billing-jobs.module.ts                       # Só os jobs periódicos, se houver (worker, ou API com RUN_WORKERS_IN_API=true)
├── billing.module.ts                            # Tudo menos HTTP: use cases, repositórios, consumidores e Facade (API e worker)
└── billing-http.module.ts                       # Só os controllers; importa o billing.module.ts (só a API)
```

> **Projectors, subscribers e assinatura de eventos** ([ADR-0038](../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md), [ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md), [ADR-0040](../decisions/0040-projector-com-varios-documentos-por-evento.md)): o projector é adaptador do read side, fica em `infra/persistence/mongodb/projectors/` e estende `StateProjector` (view de estado: relê a chave e substitui o documento), `GroupStateProjector` (o mesmo para os documentos de um grupo) ou `AppendProjector` (log: `_id = eventId`). O subscriber de Integration Event fica em `application/subscribers/`, não tem classe base, não importa `infra/` e faz efeitos no PostgreSQL só via `UnitOfWork`. Os dois assinam eventos só com `@IntegrationEventConsumer({ name: "<ctx>.<nome-kebab>" })` na classe e `@OnIntegrationEvent(contract)` nos métodos; não existe `presentation/consumers/`. Exemplos em [04-cqrs-and-events.md](./04-cqrs-and-events.md), §5.3 e §5.8.

As bases ficam em [src/shared/infra/messaging/projection/](../../src/shared/infra/messaging/projection/). O handler só escolhe o que chamar:

```typescript
// View de estado: relê a chave e substitui (ou apaga) o documento.
export class WidgetViewProjector extends StateProjector<WidgetView> {
  protected readonly view = 'example_widget_views'

  @OnIntegrationEvent(widgetRenamedV1)
  onRenamed(_event: WidgetRenamedV1, delivery: DeliveryInfo) {
    return this.refresh(delivery)
  }

  protected loadState(widgetId: string): Promise<WidgetView | null> { /* PG do módulo ou Facade */ }
}

// Log: um documento por evento.
export class WidgetLogProjector extends AppendProjector<WidgetLogEntry> {
  protected readonly view = 'example_widget_logs'

  @OnIntegrationEvent(widgetCreatedV1)
  onCreated(event: WidgetCreatedV1) {
    return this.append(event, { widgetId: event.aggregateId, title: event.payload.title })
  }
}
```

O exemplo completo, com o projector de grupo e o subscriber, está em [projection-fixtures.ts](../../test/support/projection-fixtures.ts).

## Os dois módulos Nest de um contexto ([ADR-0041](../decisions/0041-modulo-http-separado-do-modulo-do-contexto.md))

A API e o worker precisam dos consumidores do módulo, mas só a API pode ter as rotas dele. Por isso o HTTP fica num módulo Nest à parte:

```typescript
// billing.module.ts: importado pelo WorkerAppModule e pelo BillingHttpModule
@Global() // só porque exporta uma Facade (ADR-0049)
@Module({
  providers: [/* use cases, repositórios, projectors, subscribers, Facade */],
  exports: [BillingFacadeContract, CreateSubscriptionCommand /* ... */],
})
export class BillingModule {}

// billing-http.module.ts: importado só pelo AppModule
@Module({
  imports: [BillingModule],
  controllers: [CreateSubscriptionController /* ... */],
})
export class BillingHttpModule {}
```

- Os use cases são exportados só para o módulo HTTP do próprio contexto. Para outros módulos, a parte pública é a Facade, e o `no-cross-module` barra o resto.
- Módulo sem rotas não tem `<ctx>-http.module.ts`: o `AppModule` importa o `<ctx>.module.ts`.
- **Facade de outro módulo ([ADR-0049](../decisions/0049-injecao-de-facades-entre-modulos.md)):** injete o contrato de `src/shared/contracts/facades/`. O `@Global()` no `<ctx>.module.ts` que exporta a Facade dispensa importar o módulo; o `<ctx>-http.module.ts` nunca é global.
- **Jobs periódicos ([ADR-0050](../decisions/0050-jobs-periodicos-no-worker.md)):** ficam num terceiro módulo, `<ctx>-jobs.module.ts`, importado pelo `WorkerAppModule` e, só com `RUN_WORKERS_IN_API=true`, pelo `AppModule`. Não há eleição de líder: o Command precisa aceitar execuções simultâneas.

Um módulo completo com essa anatomia, do controller ao projector, está em [test/support/example-module/](../../test/support/example-module/). Ele só existe para o e2e do pipeline (T4.14).

## Regras de Dependência entre Camadas

```mermaid
flowchart BT
    Domain["1. domain/\n(Zero dependências externas)"]
    App["2. application/\n(Commands, Queries, Subscribers, Contratos)"]
    Infra["3. infra/\n(Prisma para Commands | MongoDB para Queries e Projectors)"]
    Pres["4. presentation/\n(Controllers HTTP e Webhooks)"]

    App --> Domain
    Infra --> App
    Infra --> Domain
    Pres --> App
```

