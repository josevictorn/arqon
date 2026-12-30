# ADR-0040: Usar a chave do grupo como `orderingKey` quando um evento afeta vários documentos

- **Status:** Aceito
- **Data:** 2026-12-30
- **Aceito em:** 2026-12-30
- **Decisores:** José Victor
- **Tasks relacionadas:** T4.07c (origem), T4.13a, T4.13b, T8.07, T9.02, T10.01
- **Complementa:** [ADR-0039](./0039-entrega-de-integration-events-por-fila-no-postgres.md), item 7
- **Docs afetados:** [04-cqrs-and-events.md](../architecture/04-cqrs-and-events.md) §5.3, [src/modules/AGENTS.md](../../src/modules/AGENTS.md), [catálogo de eventos](../events/catalog.md), specs de [tenancy](../modules/tenancy/spec.md), [notifications](../modules/notifications/spec.md) e [audit](../modules/audit/spec.md), [T4.13a](../roadmap/tasks/T4.13a-state-and-append-projectors.md) e [T4.13b](../roadmap/tasks/T4.13b-group-projector-and-maintenance.md)

## Contexto

O ADR-0039 define que a `orderingKey` é a chave do documento projetado e que o `StateProjector` grava **um** documento por entrega. Cada entrega tem uma única `orderingKey`. Ao aplicar isso às specs (T4.07c), alguns eventos não couberam:

| Evento | O que ele afeta |
|---|---|
| `notifications.notifications.all_read.v1` | todas as notificações não lidas do usuário, mais o contador |
| `tenancy.organization.updated.v1` / `deleted.v1` | todos os membros, convites e cargos da organização, mais o resumo dela |
| `tenancy.member.accepted.v1` | o membro, o convite, o resumo da organização e a contagem de cada cargo |
| `iam.user.updated.v1` | o mesmo usuário em **todas** as organizações dele |
| `tenancy.organization.deleted.v1` e `iam.user.anonymized.v1` no `audit` | apagam ou mascaram logs já gravados, o que o `AppendProjector` não prevê |

Se cada handler usar a chave que lhe convém, duas entregas podem gravar o mesmo documento ao mesmo tempo, e a leitura mais antiga pode ser gravada por último.

## Opções consideradas

### Opção A — `orderingKey` = grupo dono dos documentos
Todo documento pertence a **um** grupo (`organizationId`, `recipientUserId`), e todos os handlers que o alimentam usam a chave do grupo. O projector relê no PG só os documentos afetados.
- ✅ Mantém a garantia do ADR-0039: duas entregas nunca gravam o mesmo documento em paralelo.
- ✅ Não exige evento novo nem controle de versão.
- ❌ Menos paralelismo: as entregas de uma organização andam em fila, e uma entrega em backoff segura as seguintes do grupo.
- ❌ Um evento de grupo grande relê muitos documentos dentro do timeout da entrega.
- ❌ Dado que atravessa grupos (perfil do usuário) precisa de view própria e de mais uma leitura na query.

### Opção B — Um evento por documento afetado
O Command emite N eventos (um por notificação lida, um por membro).
- ✅ O `StateProjector` fica como está.
- ❌ Marcar 500 notificações como lidas gera 500 eventos e 500 entregas na transação do Command.
- ❌ O produtor passa a conhecer o formato das views; `iam` teria de saber as organizações do usuário.

### Opção C — Um documento por grupo, com listas dentro
Ex.: um documento por organização com todos os membros.
- ✅ O `StateProjector` fica como está.
- ❌ O documento cresce sem limite (planos `unlimited`, inbox) e é reescrito inteiro a cada mudança; o MongoDB limita a 16 MB.
- ❌ Paginação por cursor e TTL por notificação deixam de funcionar.

### Opção D — Chaves livres com guarda de versão
- ✅ Máximo paralelismo.
- ❌ Traz de volta o controle de versão por documento e o tombstone que o ADR-0039 eliminou.

## Decisão

**Opção A, aceita em 2026-12-30** conforme a recomendação. Mantém a garantia de ordem do ADR-0039 sem evento novo nem controle de versão. O custo aceito é uma fila única por grupo. Regras:

1. O caso de um documento por chave não muda: `orderingKey` = `_id`, `replaceOne` ou `deleteOne`.
2. Num projector de grupo, cada documento guarda o campo do grupo. O handler informa quais documentos reler (alguns ids ou o grupo inteiro). A base faz `replaceOne` com upsert dos que existem no PG e apaga os que sumiram.
3. Um projector pode ser dono de mais de uma view, desde que todas usem o mesmo grupo. Cada view continua com um único projector.
4. Dado de outro módulo que atravessa grupos vai para uma view própria, com chave própria, e a query combina as duas leituras. Primeiro caso: `member_profile_views` no `tenancy`, por `userId`.
5. Um `AppendProjector` pode ter handlers de **manutenção**, que apagam ou mascaram documentos existentes. Eles precisam ser idempotentes e usar valores fixos ou relidos, nunca deltas. Se a chave da manutenção diferir da chave dos logs, a spec do módulo descreve a guarda.

## Consequências

- **Positivas:** as specs de `tenancy`, `notifications` e `audit` ficam sem `$inc` e sem controle de versão; contadores são sempre recontados no PG.
- **Negativas / trade-offs aceitos:**
  - fila única por organização ou por usuário em cada projector;
  - releitura do grupo inteiro em `organization.updated`, que deve ser feita em lotes e pode exigir rever `EVENT_HANDLER_TIMEOUT_MS` em organizações muito grandes;
  - uma leitura a mais nas queries que mostram perfil de membro.
- **Ações decorrentes** (✅ feitas no aceite):
  - incluir o projector de grupo e a manutenção no escopo e nos testes da T4.13, e adicionar este ADR aos dela;
  - atualizar `04-cqrs-and-events.md` §5.3, `03-module-anatomy.md`, o glossário e as regras do `AGENTS.md` (raiz e `src/modules`);
  - remover as marcas "depende do ADR-0040" das specs, do catálogo e do ROADMAP.

## Regras para a IA

1. Todo documento de view pertence a uma única `orderingKey`; todos os handlers que o gravam usam essa chave.
2. Evento que afeta vários documentos usa a chave do grupo e relê os documentos no PostgreSQL; não emita um evento por documento.
3. Não denormalize numa view dado que muda por outra chave; crie uma view própria e combine na query.
4. Handler de manutenção em `AppendProjector` é idempotente e não usa `$inc` nem delta do payload.
