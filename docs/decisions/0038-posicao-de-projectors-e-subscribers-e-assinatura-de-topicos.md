# ADR-0038: Definir a camada de projectors e subscribers e como eles assinam tópicos

- **Status:** Aceito — complementado por [ADR-0039](./0039-entrega-de-integration-events-por-fila-no-postgres.md) (`StateProjector` / `AppendProjector` no lugar do `BaseProjector`; subscriber sem classe base) e por [ADR-0041](./0041-modulo-http-separado-do-modulo-do-contexto.md) (controllers em `<ctx>-http.module.ts`)
- **Data:** 2026-12-22
- **Aceito em:** 2026-12-23
- **Decisores:** José Victor
- **Tasks relacionadas:** T4.04a, T4.05a, T4.05b, T4.06, T6.08, T6.10
- **Docs afetados:** [03-module-anatomy.md](../architecture/03-module-anatomy.md), [02-directory-structure.md](../architecture/02-directory-structure.md), [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) §5.3, [src/modules/AGENTS.md](../../src/modules/AGENTS.md), [docs/modules/iam/spec.md](../modules/iam/spec.md) §3.3

## Contexto

A documentação coloca os projectors em três lugares diferentes:

- [03-module-anatomy.md](../architecture/03-module-anatomy.md) e [src/modules/AGENTS.md](../../src/modules/AGENTS.md): `application/projectors/`, e `presentation/consumers/` como "Kafka Controllers que delegam para Subscribers e Projectors";
- [02-directory-structure.md](../architecture/02-directory-structure.md): `BaseProjector` em `src/shared/infra/database/mongodb/`;
- spec do `iam` §3.3: `src/modules/iam/presentation/projectors/`.

O exemplo do §5.3 de [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) põe o projector em `application/` injetando o `MongoReadService`. Isso viola uma regra inegociável do `AGENTS.md`: `application/` não depende de `infra/` nem de drivers, e o `arch:check` (`application-no-infra`) reprova o import do `mongodb`. Pela hierarquia de verdade, a regra do `AGENTS.md` prevalece sobre o blueprint.

Também falta definir **como** um consumidor declara os tópicos que trata (decorator, `forFeature` ou consumer explícito em `presentation/`), o que a T4.04a precisa para descobrir os handlers no boot.

## Opções consideradas

### Opção A — Projectors em `infra/`, subscribers em `application/`, assinatura por decorator na própria classe
- **Projector** = adaptador do read side: `src/modules/<ctx>/infra/persistence/mongodb/projectors/<x>.projector.ts`, estende o `BaseProjector` de `src/shared/infra/messaging/projection/` e usa o driver `mongodb` tipado.
- **Subscriber** = orquestração de negócio: `src/modules/<ctx>/application/subscribers/<x>.subscriber.ts`, estende o `BaseSubscriber` de `src/shared/application/messaging/` e chama use cases e portas (`UnitOfWork`, `ProcessedEventsStore`).
- **Assinatura:** decorators só de metadata em `src/shared/application/messaging/` (`@IntegrationEventConsumer({ name })` na classe e `@OnIntegrationEvent(contract)` no método), descobertos no boot por `DiscoveryService` (precedente: `@Resilient` + `ResilientMethodsExplorer`). Não existe `presentation/consumers/`.
- ✅ Respeita o `application-no-infra` sem inventar abstração sobre operadores do Mongo.
- ✅ Uma classe por consumidor, sem a camada extra de "Kafka controller" que só repassa a chamada.
- ✅ Projector testado onde ele tem valor: int contra o Mongo real (já é a regra do `test/AGENTS.md`).
- ❌ Muda a anatomia documentada (sai `application/projectors/` e `presentation/consumers/`).

### Opção B — Tudo em `application/`, com uma porta `ViewProjectionStore`
- O projector fica em `application/projectors/` e escreve por uma porta com um tipo próprio de update (`$set`, `$inc`, `$push`... como objetos simples), implementada no infra pelo Mongo.
- ✅ Mantém a anatomia como está.
- ❌ Reimplementa (com tipos piores) a API de update do Mongo; cada operador novo exige mexer na porta.
- ❌ Fakes da porta precisam emular operadores do Mongo para os unit terem valor.

### Opção C — Consumers explícitos em `presentation/consumers/` delegando para projectors e subscribers
- ✅ Separação clássica de "porta de entrada".
- ❌ Um arquivo a mais por consumidor, só para repassar a chamada; o projector continua precisando de uma das soluções acima para escrever no Mongo.

## Decisão

**Opção A, aceita em 2026-12-23** conforme a recomendação. É a única que cumpre a regra de camadas sem criar uma abstração sobre o Mongo, e reduz o número de arquivos por consumidor. A anatomia muda pouco: o projector desce para `infra/persistence/mongodb/`, onde já estão os `schemas/` (índices) e o repositório de leitura da mesma view.

1. Projector: `src/modules/<ctx>/infra/persistence/mongodb/projectors/<x>.projector.ts`, estende `BaseProjector`.
2. Subscriber de Integration Event: `src/modules/<ctx>/application/subscribers/<x>.subscriber.ts`, estende `BaseSubscriber`.
3. Assinatura: `@IntegrationEventConsumer({ name: "<consumer-name>" })` na classe e `@OnIntegrationEvent(contract)` em cada método handler; decorators só de metadata, em `src/shared/application/messaging/`. Um método por contrato, um contrato por método.
4. O consumidor é provider comum do `<ctx>.module.ts`; o runtime da T4.04a só o assina no processo de worker (ou com `RUN_WORKERS_IN_API=true`).
5. A pasta `presentation/consumers/` sai da anatomia.


## Consequências

- **Positivas:** nenhuma exceção às regras de camadas; menos arquivos por consumidor; descoberta automática igual à do `@Resilient`.
- **Negativas / trade-offs aceitos:** a anatomia documentada muda e a spec do `iam` precisa de ajuste (`presentation/projectors/` → `infra/persistence/mongodb/projectors/`).
- **Ações decorrentes:**
  - ✅ Feito no aceite: [03-module-anatomy.md](../architecture/03-module-anatomy.md), [02-directory-structure.md](../architecture/02-directory-structure.md), o §5.3 de [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md), [src/modules/AGENTS.md](../../src/modules/AGENTS.md) e a spec do `iam` §3.3.
  - T4.04a implementa decorators e descoberta; T4.05a/T4.05b, as classes base nos lugares acima.

## Regras para a IA

1. Projector nunca fica em `application/`; fica em `infra/persistence/mongodb/projectors/` e estende `BaseProjector`.
2. Subscriber de Integration Event fica em `application/subscribers/`, estende `BaseSubscriber` e nunca importa `infra/`.
3. Tópico é assinado só por `@OnIntegrationEvent(contract)` numa classe com `@IntegrationEventConsumer({ name })`; nunca chame o `EventConsumerGateway` direto de um módulo.
4. Não crie `presentation/consumers/`.
