# AGENTS.md

Instruções para agentes de IA neste repositório. **Leia este arquivo inteiro antes de qualquer tarefa.**
Ele é curto de propósito; os detalhes ficam nos links.

## O projeto

Boilerplate SaaS em **NestJS + Fastify** com DDD, Clean/Hexagonal Architecture e **CQRS poliglota**: escrita em PostgreSQL (Prisma) + Outbox → fila de entregas no próprio PostgreSQL → Projectors → leitura em MongoDB (ADR-0039). Visão geral: [ARCHITECTURE.md](./ARCHITECTURE.md).

## Como trabalhar (obrigatório)

1. Toda mudança nasce de uma task em [`docs/roadmap/`](./docs/roadmap/ROADMAP.md). Sem task, pergunte antes.
2. Siga a skill [`execute-roadmap-task`](./.agents/skills/execute-roadmap-task/SKILL.md): **leia → planeje → aguarde aprovação → implemente → verifique → documente**.
3. Carregue **só** os docs linkados na task. Não leia `docs/architecture/` inteiro.
4. Uma task = uma branch (`task/T<id>-<slug>`) = um PR. Não amplie o escopo; anote ideias em "Follow-ups" no PR.
5. Encontrou uma decisão não coberta? **Pare** e proponha um ADR ([`write-adr`](./.agents/skills/write-adr/SKILL.md)). Não decida em silêncio.
6. Um ADR com status **Proposto** que bloqueia a task = não implemente; peça a decisão.

## Hierarquia de verdade (em caso de conflito)

`ADR Aceito` > `docs/modules/<ctx>/spec.md` & `prd.md` > `docs/architecture/*` > código existente > seu conhecimento prévio.

## Regras inegociáveis

- `domain/` é TypeScript puro: zero imports de framework, ORM, driver, Zod ou outras camadas.
- `application/` depende só de `domain/` e de contratos (abstract classes). Nunca de `infra/` ou `presentation/`.
- Um módulo **nunca** importa arquivos de outro módulo. Comunicação só via `src/shared/contracts` (Facades, injetadas pelo contrato, sem importar o módulo Nest do outro contexto — ADR-0049 — e Integration Events).
- Use cases retornam `Either<DomainError, T>`; não lançam exceção para erro de negócio esperado. Controllers convertem com `unwrapOrThrow(result)` e retornam o DTO de sucesso; erros HTTP saem só pelo `GlobalDomainExceptionFilter` em Problem Details (ADR-0029); a única exceção são os probes `/health/*` (ADR-0033).
- Commands escrevem no Postgres via `UnitOfWork` + Outbox. Queries leem **só** do MongoDB/Redis (única exceção: `ListMyActiveSessionsQuery` do `iam`, ADR-0048). Integration Event só nasce por `uow.addIntegrationEvent`; ninguém lê nem grava `event_deliveries` fora de `src/shared/infra/messaging/` e do `PrismaUnitOfWork` (ADR-0039).
- Consumidores são idempotentes por construção (ADR-0039). Subscriber faz efeitos no Postgres só via `UnitOfWork`, na transação da entrega (sem `processed_events`). Projector de view estende `StateProjector` (relê o estado da chave e faz `replaceOne`/`deleteOne`; `orderingKey` = chave do documento) ou, quando o evento afeta vários documentos, `GroupStateProjector` (`orderingKey` = chave do grupo dono deles — ADR-0040); projector de log estende `AppendProjector` (`_id = eventId`). Nunca `$inc`/`$set` parcial derivado do payload. Consumidor = `@IntegrationEventConsumer({ name: "<ctx>.<nome>" })`, nome persistido; falha final = entrega `FAILED`.
- Toda chamada externa fica em `src/integrations/` atrás de Gateway + ACL + policy de resiliência.
- IDs de entidades, agregados e eventos são **UUIDv7 gerados no domínio** (`UniqueEntityID`); nunca `autoincrement`, `uuid()` do banco ou UUIDv4 (ADR-0014).
- JWT só com **EdDSA (Ed25519) via `jose`**, atrás de `TokenEncrypterGateway`; o refresh token é opaco, nunca JWT. Proibido `HS256`/`RS256` (ADR-0015).
- O tenant ativo vem **por requisição** (`:orgId` ou header `X-Organization-Id`, validado no Redis pelo Guard); nunca do JWT nem do body (ADR-0016).
- Toda rota exige login; rota pública só com `@Public()`. Guard nunca importa de `src/modules/` (usa as portas de `src/shared/application/auth/`), e erro ao consultar sessão ou permissão nega o acesso (ADR-0042).
- Isolamento multi-tenant em 3 camadas: Guard + CASL, `organizationId` explícito em todo `where` de repositório e PostgreSQL RLS via `set_config('app.current_tenant_id', …, true)` (equivale a `SET LOCAL`) aplicado pelo `UnitOfWork` (ADR-0017).
- `IntegrationEvent` segue o envelope do ADR-0019; `eventId`, `tenantId`, `correlationId`, `traceparent` e `actor` são preenchidos via `AsyncLocalStorage`, nunca à mão.
- Contratos de evento nascem em Zod (`defineIntegrationEventContract`) e mudança incompatível = novo `.vN` no nome do evento; o snapshot de JSON Schema no repositório pega mudanças acidentais (ADR-0023, ADR-0039).
- Erros de domínio têm `code` + `i18nKey`; nada de mensagens hardcoded. Toda chave existe em `en` **e** `pt-BR`.
- Logs `info`/`warn`/`error` vivem **só nas fronteiras** (Canonical Log Lines em HTTP, entregas de eventos e Circuit Breakers — ver ADR-0013 e ADR-0039). Em Use Cases, use apenas `LoggerPort.debug()` ou `LogContextPort.set()` (`src/shared/application/logging/`, ADR-0032). Proibido *log-and-rethrow* e stack trace em erros 4xx de negócio.
- Nunca hardcode o nome do projeto (`arqon`) em `src/`; use variáveis de ambiente (`APP_NAME`, `APP_SLUG`) para permitir inicialização limpa de novos projetos (ver ADR-0012).
- Proibido: `any` explícito, `console.log` em `src/`, `// @ts-ignore`, `biome-ignore` sem justificativa, desabilitar testes.
- **Nunca faça `git commit` ou `git push`:** deixe todas as alterações na working tree para revisão e commit manual do humano.
- Código, identificadores e mensagens de commit sugeridas em **inglês**. Docs e ADRs em **português**.

## Comandos

Todos são scripts reais do `package.json` (garantido por `test/infra/agents-md.spec.ts`).

| Objetivo | Comando |
|---|---|
| Instalar | `pnpm install` |
| Rodar a API em watch / build / produção | `pnpm dev` / `pnpm build` / `pnpm start` |
| Rodar o worker (processo próprio, probes e `/metrics` em `WORKER_PORT`) em watch / produção | `pnpm dev:worker` / `pnpm start:worker` |
| Subir infra `core` (Postgres, Mongo, Redis) e `mail-storage` (RustFS, Mailpit) / todos os profiles | `pnpm infra:up` / `pnpm infra:up:full` |
| Parar infra (mantém volumes) / parar e **apagar** volumes | `pnpm infra:down` / `pnpm infra:reset` |
| Prisma: gerar client / nova migration (dev) / aplicar migrations (CI, produção) | `pnpm db:generate` / `pnpm db:migrate` / `pnpm db:deploy` |
| Devolver entregas de eventos `FAILED` à fila (depois de `pnpm build`; `--all` só conta sem `--yes`) | `pnpm events:redrive --id <id>` / `--consumer <nome>` / `--all --yes` |
| Lint + format (checar / corrigir / só formatar) | `pnpm lint` / `pnpm lint:fix` / `pnpm format` |
| Typecheck | `pnpm typecheck` |
| Regras de arquitetura (ADR-0010) | `pnpm arch:check` |
| Testes unit / int / e2e / todos | `pnpm test:unit` / `pnpm test:int` / `pnpm test:e2e` / `pnpm test` |
| Cobertura (unit) | `pnpm test:cov` |
| Verificação completa (antes do PR) = lint + typecheck + arch + cov (100% em core) | `pnpm verify` |
| Inicializar um novo projeto a partir do boilerplate (ADR-0012) | `pnpm init:project --name <slug>` |
| Rodar hooks manualmente | `pnpm lefthook run pre-commit` / `pnpm lefthook run pre-push` · `echo "msg" \| pnpm commitlint` |

`test:int` e `test:e2e` exigem `pnpm infra:up` (o CI faz o mesmo: profiles `core` e `mail-storage`).

## Armadilhas conhecidas

- **`import type` quebra a DI do Nest.** A regra `useImportType` do Biome está desligada de propósito: classes injetadas pelo construtor precisam de import de valor para o `design:paramtypes` existir. Não converta para `import type`.
- **Vitest sem SWC = DI quebrada em silêncio.** O esbuild não emite metadata de decorators; os testes compilam via `unplugin-swc` (`vitest.config.mts`). Não troque o transformer.
- **Onde fica cada teste:** unit `src/**/*.spec.ts`, integração `src/**/*.int-spec.ts`, e2e `test/**/*.e2e-spec.ts`. Fora desses globs o teste não roda.
- **`test/architecture/fixtures/` viola as regras de propósito** (prova o `arch:check`) e é excluído de Biome, `tsc` e dependency-cruiser. Não "conserte" nem importe esses arquivos.
- **MongoDB 8 não sobe em kernel Linux `6.19`–`7.0.13`** (Docker Desktop antigo). Veja "Troubleshooting" no [README](./README.md).
- **OpenTelemetry só funciona por preload.** `pnpm start`/`pnpm dev` carregam `dist/instrumentation.js` com `--require` antes do `main`. Não mova a inicialização do SDK para o `main.ts` nem importe `@nestjs/core`, `fastify`, `mongodb`, `ioredis`, `@prisma/client` ou `pino` no grafo do `instrumentation.ts`: os spans somem em silêncio (`test/scripts/instrumentation-preload.spec.ts` barra).
- **`pnpm dev` e `pnpm dev:worker` não rodam juntos:** os dois apagam e recompilam o mesmo `dist/`. Em desenvolvimento, use `RUN_WORKERS_IN_API=true` com `pnpm dev`. Rode o worker sempre pelos scripts: são eles que definem `PROCESS_ROLE=worker`, de onde sai o `service.name`.
- **`LISTEN` não passa pelo Prisma nem pelo PgBouncer em modo *transaction*.** O worker de entregas escuta `outbox_new_event` numa conexão `pg` dedicada (`DATABASE_LISTEN_URL`) em `src/shared/infra/messaging/` (ADR-0039).
- **Regras por pasta:** `src/shared/core`, `src/shared/infra`, `src/modules`, `src/integrations` e `test` têm `AGENTS.md` próprio (com symlinks `CLAUDE.md`/`GEMINI.md`). Leia o da pasta que vai editar.

## Onde está cada coisa

| Preciso de... | Vá em |
|---|---|
| Fluxo de trabalho, DoD, checklist de review | [docs/workflow.md](./docs/workflow.md) |
| Mapa de toda a documentação | [docs/README.md](./docs/README.md) |
| Decisões e o porquê | [docs/decisions/](./docs/decisions/README.md) |
| Requisitos de produto e regras de negócio de um módulo | `docs/modules/<ctx>/prd.md` e `docs/modules/<ctx>/spec.md` |
| Lista de eventos (tópicos, produtores, consumidores) | [docs/events/catalog.md](./docs/events/catalog.md) |
| Vocabulário do domínio | [docs/glossary.md](./docs/glossary.md) |
| Receitas (criar módulo, command, projector...) | [.agents/skills/](./.agents/skills/README.md) |

## Definition of Done (resumo)

`pnpm verify` verde · testes novos cobrindo o comportamento · critérios de aceite da task marcados · ADR criado se houve decisão · docs/spec/catálogo/skills atualizados se algo mudou · ROADMAP atualizado. Detalhes em [docs/workflow.md](./docs/workflow.md#definition-of-done).

