> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

> ⚠️ **Mensageria substituída pelo [ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md) (2026-12-29):** os Integration Events são entregues por uma fila no PostgreSQL (`event_deliveries`), sem Kafka, Schema Registry, consumer groups nem `.dlq`; os projectors releem o estado (`StateProjector` / `AppendProjector`). Onde este texto falar de Kafka, relay ou deduplicação de consumidores, vale o ADR. A reescrita deste doc é a T4.07b.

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
│   ├── subscribers/                             # Handlers de Domain Events e de Integration Events de negócio (estendem BaseSubscriber)
│   └── policies/                                # Definições CASL específicas do módulo (BillingAbility)
│
├── infra/                                       # DETALHES TÉCNICOS DO MÓDULO
│   └── persistence/
│       ├── prisma/                              # WRITE SIDE (PostgreSQL)
│       │   ├── repositories/                    # PrismaSubscriptionsRepository
│       │   └── mappers/                         # PrismaSubscriptionMapper (toDomain / toPrisma)
│       └── mongodb/                             # READ SIDE (MongoDB Views Desnormalizadas)
│           ├── repositories/                    # MongoBillingReadRepository
│           ├── projectors/                      # Sincronizadores Kafka -> MongoDB (billing-overview.projector.ts, estendem BaseProjector)
│           └── schemas/                         # Índices e validação da collection (billing_overview_views)
│
├── presentation/                                # PORTA DE ENTRADA (HTTP / Webhooks)
│   ├── http/
│   │   ├── controllers/                         # CreateSubscriptionController, GetBillingOverviewController
│   │   ├── dtos/                                # Zod Schemas + createZodDto (nestjs-zod)
│   │   └── presenters/                          # SubscriptionPresenter (toHTTP)
│
└── billing.module.ts                            # Declara providers internos e exporta APENAS o BillingFacadeContract
```

> **Projectors, subscribers e assinatura de tópicos** ([ADR-0038](../decisions/0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md)): o projector é adaptador do read side e fica em `infra/persistence/mongodb/projectors/` (estende `BaseProjector`); o subscriber de Integration Event fica em `application/subscribers/` (estende `BaseSubscriber`, sem importar `infra/`). Os dois assinam tópicos só com `@IntegrationEventConsumer({ name })` na classe e `@OnIntegrationEvent(contract)` nos métodos; não existe `presentation/consumers/`.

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

