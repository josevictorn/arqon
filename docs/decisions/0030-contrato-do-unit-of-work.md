# ADR-0030: Definir o contrato do `UnitOfWork` (obrigatoriedade, `Left`, versão otimista, Integration Events e aninhamento)

- **Status:** Aceito — complementado por [ADR-0039](./0039-entrega-de-integration-events-por-fila-no-postgres.md) (fan-out de entregas no fechamento da transação; o handler se junta à transação da entrega)
- **Data:** 2026-11-28
- **Decisores:** José Victor
- **Tasks relacionadas:** T3.05c, T3.11, F6+ (repositórios de módulo)
- **Docs afetados:** [ADR-0009](./0009-domain-events-e-unit-of-work.md) (regra 2 substituída), [ADR-0025](./0025-dispatcher-de-domain-events-por-instancia.md) (ponto a decidir), [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md), `src/shared/infra/AGENTS.md`, [T3.05c](../roadmap/tasks/T3.05c-prisma-unit-of-work.md), [T3.11](../roadmap/tasks/T3.11-test-infrastructure.md)

## Contexto

O [ADR-0009](./0009-domain-events-e-unit-of-work.md) fixou **como** o `UnitOfWork` funciona: o `tx` fica em `AsyncLocalStorage` (A1), os Domain Events são despachados dentro da transação (B1) e o Command chama `uow.addIntegrationEvent(...)` (C1). O [ADR-0025](./0025-dispatcher-de-domain-events-por-instancia.md) pôs o despacho no `UnitOfWork`. Ficaram em aberto cinco pontos do **contrato** que a T3.05c implementa e que a T3.11 (`FakeUnitOfWork`) e todos os Commands da F6+ vão seguir:

1. **Obrigatoriedade.** A regra 2 do ADR-0009 só exige `uow.execute` para Commands com mais de um agregado ou com Integration Event. Como o ADR-0025 tirou o despacho dos repositórios, um Command com um só agregado que gera Domain Event fora do `execute` **perde o evento em silêncio**.
2. **`Left` dentro do `execute`.** Use cases devolvem `Either` (AGENTS.md). Se o `work` grava algo e depois devolve `left(...)`, falta definir se há commit ou rollback.
3. **Versão e concorrência otimista.** `AggregateRoot` guarda `version` como `readonly` e diz que "incrementar é papel do repositório" (`src/shared/core/domain/aggregate-root.ts`). O envelope (ADR-0019) exige `aggregateVersion >= 1`. Falta definir quem calcula a versão, como o conflito é detectado e como ele chega ao use case.
4. **Assinatura de `addIntegrationEvent`.** O `NewIntegrationEvent` da T2.05 não traz `schemaVersion` (ADR-0023), e o `UnitOfWork` precisa validar o payload antes de gravar no Outbox.
5. **`execute` aninhado.** Um Command pode chamar outro serviço de aplicação que também abre `execute`.

## Opções consideradas

### 1. Obrigatoriedade

- **1A — Todo Command que altera agregado roda em `uow.execute`.** ✅ Um caminho só; nenhum Domain Event se perde; o `tenant` do RLS (ADR-0017) é aplicado sempre pelo mesmo lugar. ❌ Uma transação a mais em Commands triviais (custo desprezível no PostgreSQL).
- **1B — Manter a regra do ADR-0009 e criar outro caminho para um agregado só** (ex.: o repositório despacha). ❌ Contradiz o ADR-0025 (regra 3) e cria dois caminhos com semânticas diferentes.

### 2. `Left` dentro do `execute`

- **2A — Rollback em `Left`, e o mesmo `Left` é devolvido.** Assinatura `execute<L, R>(work: () => Promise<Either<L, R>>): Promise<Either<L | ConcurrencyError, R>>`. ✅ "Falhou a regra de negócio, nada foi gravado" sem o use case lançar exceção (AGENTS.md, ADR-0026). ❌ Um Command que quisesse gravar algo **e** devolver erro (ex.: contador de tentativas) precisa de outro `execute` separado.
- **2B — Commit em `Left`; só exceção faz rollback.** ❌ Obriga todo use case a verificar o `Either` antes de qualquer escrita, ou a lançar, o que fere a regra "não lance para erro de negócio".

### 3. Versão e concorrência otimista

- **3A — Repositório com `UPDATE … WHERE id = $1 AND version = $expected` e `SET version = version + 1`; agregado novo entra com `version = 1`.** Zero linhas afetadas → o repositório lança `OptimisticLockException` (infra, `Error`). O `UnitOfWork` captura **só essa exceção** no nível mais externo, faz rollback e devolve `left(new ConcurrencyError(resource, id))` (o `DomainError` `409` que já existe em `common-errors.ts`, com a chave `errors.common.concurrency_conflict` em `en` e `pt-BR`). O `aggregateVersion` do envelope é a versão **gravada** pelo save, ou seja `aggregate.version + 1`, informada pelo Command. `AggregateRoot` continua imutável na versão: a próxima leitura traz a nova versão.
  - ✅ Conflito vira resposta `409` em Problem Details pelo caminho normal (`unwrapOrThrow`, ADR-0029), sem `try/catch` no use case.
  - ✅ Não muda `src/shared/core`.
  - ❌ O Command calcula `aggregate.version + 1` à mão; um erro aqui só aparece no projector (evento com versão errada).
- **3B — Igual a 3A, mas o repositório atualiza a versão do agregado em memória** (método público tipo `markPersisted(version)` no `AggregateRoot`). ✅ O Command usa `aggregate.version` depois do save. ❌ Abre um mutador público no core que o domínio poderia chamar; muda T2.03 já entregue.
- **3C — Sem locking otimista; última escrita vence.** ❌ Projectors e o `aggregateVersion` perdem sentido sob concorrência.

### 4. Assinatura de `addIntegrationEvent`

- **4A — `addIntegrationEvent(contract, { aggregateId, aggregateVersion, payload })`.** O `UnitOfWork` usa `contract.eventName` e `contract.schemaVersion`, valida o `payload` com `contract.payloadSchema` e o envelope completo com `contract.envelopeSchema`. Payload inválido é erro de programação: lança, faz rollback, **não** vira `Left`. ✅ O tipo do payload é inferido do contrato; impossível errar `eventName` ou `schemaVersion`. ✅ `src/shared/application` pode importar `src/shared/contracts` (o `arch:check` não proíbe Zod em `application/`). ❌ `NewIntegrationEvent` (T2.05) deixa de ser a entrada do UoW e fica só como tipo do core.
- **4B — `addIntegrationEvent(event: NewIntegrationEvent & { schemaVersion })`.** ❌ `eventName`/`schemaVersion` digitados à mão, sem validação nem inferência do payload.

### 5. `execute` aninhado

- **5A — Junta-se à transação externa, sem *savepoint*; só o nível mais externo aplica o tenant, despacha eventos, grava o Outbox, faz `pg_notify` e commit.** Um `Left` ou exceção no nível interno marca a transação como **rollback-only**: o externo faz rollback mesmo que devolva `Right`, e nesse caso lança erro de programação (`UnitOfWorkRollbackOnlyError`) para que o erro não seja engolido. ✅ Simples e seguro: nunca há commit parcial de um `Left` interno. ❌ Não há como "tentar e seguir" dentro da mesma transação.
- **5B — *Savepoint* por nível.** ✅ Desfaz só o interno. ❌ Mais complexo com Prisma (sem API de savepoint); Domain Events e Integration Events precisam ser desfeitos por nível.
- **5C — Proibir aninhamento (lança).** ❌ Impede compor serviços de aplicação.

## Decisão

**1A + 2A + 3A + 4A + 5A**, aprovadas por José Victor em 2026-11-28.

Juntas, dão um contrato com um caminho só: todo Command que altera estado entra em `uow.execute`, que é atômico para tudo (linha, Domain Events, Outbox, `pg_notify`), trata `Left` e conflito de versão como "nada gravado" e nunca exige `try/catch` no use case. 3A em vez de 3B mantém o `AggregateRoot` imutável e não mexe em código do core já entregue; o custo (`version + 1` no Command) fica coberto por uma regra para a IA e pelos testes de projector. 5A em vez de 5B evita *savepoints*, que o Prisma não expõe, e o flag rollback-only impede que um `Left` interno seja gravado por engano.

Detalhes de comportamento que a recomendação inclui:
- `execute` exige um `RequestContext` ativo (T3.05b); fora dele lança `RequestContextNotActiveError`, porque o envelope precisa de `correlationId` e `actor`.
- `track(aggregate)` e `addIntegrationEvent(...)` fora de um `execute` lançam erro de programação.
- A ordem dentro da transação é fixa: `set_config` → `work` → laço de dispatch → Outbox → `pg_notify` → commit (ADR-0007, ADR-0009, ADR-0017).


## Consequências

- **Positivas:**
  - Nenhum Domain Event se perde, e o tenant do RLS é aplicado em todo Command.
  - Conflito de concorrência chega ao cliente como `409` Problem Details sem código extra no use case.
  - Payload e `schemaVersion` do Outbox sempre conferem com o contrato Zod (ADR-0020, ADR-0023).
  - O `FakeUnitOfWork` da T3.11 tem uma semântica fechada para imitar.
- **Negativas / trade-offs aceitos:**
  - Uma transação por Command, mesmo nos triviais.
  - `aggregateVersion` calculado no Command (`aggregate.version + 1`).
  - Sem gravação parcial: quem precisar gravar algo mesmo em erro abre outro `execute`.
- **Ações decorrentes:**
  - **ADR-0009:** a regra 2 passa a ser "todo Command que altera agregado executa dentro de `uow.execute`" (nota de complemento apontando para este ADR).
  - **T3.05c:** implementar o contrato, reutilizando o `ConcurrencyError` existente; criar `OptimisticLockException` (com `resource` e `id`) e os erros de programação `UnitOfWorkNotActiveError`, `UnitOfWorkRollbackOnlyError`, `InvalidIntegrationEventError` e `DomainEventDispatchLimitError`; remover o bloqueio da task.
  - **T3.11:** `FakeUnitOfWork` segue 2A e 5A.
  - **F6+:** repositórios implementam o `UPDATE` condicional de 3A.
  - [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) e `src/shared/infra/AGENTS.md` com a assinatura final.

## Regras para a IA

1. Todo Command que altera agregado roda dentro de `uow.execute` e chama `uow.track(aggregate)` para cada agregado alterado; nunca despache Domain Events fora do `UnitOfWork`.
2. Para desfazer uma operação por regra de negócio, devolva `left(...)` de dentro do `work`; não lance exceção e não grave nada esperando que o `Left` "comite".
3. Integration Events entram só por `uow.addIntegrationEvent(contract, { aggregateId, aggregateVersion, payload })`, com `aggregateVersion = aggregate.version + 1` (a versão que o save grava); nunca monte o envelope nem informe `eventName`/`schemaVersion` à mão.
4. Repositórios salvam com `WHERE id = … AND version = <aggregate.version>` e `version + 1`, e lançam `OptimisticLockException` quando nenhuma linha é afetada; use cases nunca capturam essa exceção (o `UnitOfWork` a converte em `ConcurrencyError`).
5. Um `execute` aninhado nunca faz commit próprio; não use `try/catch` para "recuperar" um `Left` ou exceção interna e seguir na mesma transação.
