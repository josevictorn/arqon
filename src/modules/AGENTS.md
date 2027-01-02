# src/modules — bounded contexts (regras locais)

## Antes de codar
- Leia `docs/modules/<ctx>/prd.md` (o quê/por quê) e `docs/modules/<ctx>/spec.md` (regras, invariantes, eventos). Regra que não está na spec = pergunte, não invente.
- Evento novo ou alterado → atualize [docs/events/catalog.md](../../docs/events/catalog.md) no mesmo PR.

## Anatomia (fixa para todo módulo)
`domain/` (entities, value-objects, events, factories, services, errors) · `application/` (repositories, read-models, facades, use-cases/commands|queries, subscribers, policies) · `infra/persistence/` (`prisma/` escrita, `mongodb/` leitura: `repositories/`, `projectors/`, `schemas/`) · `presentation/` (`http/`) · `<ctx>.module.ts` · `<ctx>-http.module.ts`. Detalhes: [03-module-anatomy.md](../../docs/architecture/03-module-anatomy.md).
- **Consumidores de Integration Event (ADR-0038, ADR-0039, ADR-0040):** projector em `infra/persistence/mongodb/projectors/` estendendo `StateProjector` (view: relê o estado da chave; `orderingKey` = chave do documento), `GroupStateProjector` (o evento afeta vários documentos; `orderingKey` = chave do grupo dono deles; cada documento tem uma única chave) ou `AppendProjector` (log: `_id = eventId`); subscriber em `application/subscribers/`, sem classe base nem `processed_events`, com efeitos no Postgres só via `UnitOfWork` (sem importar `infra/`). Assinatura só por `@IntegrationEventConsumer({ name: "<ctx>.<nome>" })` + `@OnIntegrationEvent(contract)`; o nome é persistido. Não crie `presentation/consumers/`. Bases em `src/shared/infra/messaging/projection/`: na view, implemente `loadState(key)` (`null` = apagado) e chame `this.refresh(delivery)` no handler; no log, `this.append(event, entry)`. O `_id` é da base, nunca do conteúdo. Exemplo de cada um, com o subscriber: `test/support/projection-fixtures.ts`. No grupo, declare cada view (`collection`, `groupField`, `loadByIds` e, para reler tudo, `loadPage` ordenada por `_id`) e chame `refreshDocuments(delivery, view, ids)`, `refreshGroup(delivery, view)` ou, se o evento já diz que nada pode sobrar, `removeGroup(delivery, view)`. Toda query filtra pelo grupo. Manutenção de log: `this.erase(filtro)` ou `this.mask(filtro, valores)`, com valores fixos ou relidos.

## Nomes de arquivo (kebab-case + sufixo)
- `create-subscription.command.ts` · `get-billing-overview.query.ts` · `billing-overview.projector.ts` · `invoice-paid.subscriber.ts`
- Contrato de repositório (abstract class) em `application/repositories/`; implementação `Prisma*`/`Mongo*` em `infra/persistence/`.

## Multi-tenant (ADR-0017)
- Agregado de tenant carrega `organizationId`; **todo** método de repositório recebe `organizationId` explícito e o usa no `where`. Nada de `findById(id)` solto para dados de tenant.
- Tabela nova de tenant = migration com `ENABLE` + `FORCE ROW LEVEL SECURITY` e a policy padrão do ADR-0017.
- Ação de usuário passa por policy CASL do módulo (`application/policies/`) com `subject()`.

## Fronteiras
- Outro módulo só via `src/shared/contracts` (Facade síncrona ou Integration Event). Import de `src/modules/<outro>/` reprova no `arch:check` (`no-cross-module`).
- **Dois módulos Nest (ADR-0041):** `<ctx>.module.ts` tem tudo menos HTTP e é importado pelo `WorkerAppModule`; `<ctx>-http.module.ts` declara os controllers, importa o primeiro e é importado só pelo `AppModule`. Nunca declare controller no `<ctx>.module.ts`: a rota apareceria no worker, sem as proteções da API.
- `<ctx>.module.ts` exporta a implementação do Facade contract e os use cases usados pelos controllers do próprio contexto. Para outros módulos, só a Facade é pública.
- **Facade entre módulos (ADR-0049, a partir da T6.09):** quem consome injeta o contrato de `src/shared/contracts/facades/<ctx>.facade.ts`, sem importar módulo nem usar `forwardRef`. Só o `<ctx>.module.ts` que exporta Facade leva `@Global()`. A implementação lê só os repositórios do próprio módulo, sem Commands nem outras Facades.
- **Job periódico (ADR-0050, a partir da T6.07d):** classe em `infra/jobs/` que estende `PeriodicJob` e só chama um Command, declarada no `<ctx>-jobs.module.ts` (worker, ou API com `RUN_WORKERS_IN_API=true`). Todo Command de job tem um teste com duas execuções simultâneas.
- Módulo depende do Gateway em `src/integrations/<x>/contracts`, nunca de `providers/`.

## Referência
`src/modules/iam` a partir da F6 (até lá: o módulo de exemplo em `test/support/example-module/`, [03-module-anatomy.md](../../docs/architecture/03-module-anatomy.md) e os exemplos de [04-cqrs-and-events.md](../../docs/architecture/04-cqrs-and-events.md)).
