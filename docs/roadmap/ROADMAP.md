# Roadmap de Implementação

Fonte única do **que falta fazer, em que ordem e com qual status**. Substitui o §14 do blueprint original.

- Tasks com arquivo detalhado → link na coluna ID. Sem link = ainda não detalhada (é detalhada *just-in-time* ao iniciar a fase, via skill [`detail-task`](../../.agents/skills/detail-task/SKILL.md)).
- **Bloqueios:** uma task não começa enquanto um ADR listado nela estiver ⏳ Proposto, ou enquanto uma dependência não estiver ✅.
- Status: ☐ A fazer · 📝 Detalhada · 🔄 Em andamento · 👀 Em review · ✅ Concluída · ⛔ Bloqueada

```mermaid
flowchart LR
  F0["F0 Docs e decisões"] --> F1["F1 Fundação e tooling"]
  F1 --> F2["F2 shared/core"]
  F2 --> F3["F3 shared/infra"]
  F3 --> F4["F4 Eventos no PostgreSQL"]
  F3 --> F5["F5 Gateways e integrações"]
  F4 --> F6["F6 iam (referência)"]
  F5 --> F6
  F6 --> F7["F7 billing"]
  F7 --> F8["F8 tenancy"]
  F8 --> F9["F9 notifications"]
  F8 --> F10["F10 audit"]
  F9 --> F11["F11 Hardening"]
  F10 --> F11
```

---

## F0 — Documentação e decisões

**Saída da fase:** estrutura de docs criada; ADRs que bloqueiam a F1 decididos; PRDs e specs completas dos 5 módulos fechados.

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| T0.01 | Estrutura de docs, AGENTS.md, ADRs iniciais, roadmap, specs, skills de workflow | — | 0001, 0002 | ✅ |
| T0.02 | **(Humano)** Decidir ADRs iniciais (0003 a 0011 todos ✅ Aceitos) | T0.01 | 0003–0011 | ✅ |
| T0.03 | PRD (`prd.md`) + Spec (`spec.md`) completa do módulo `iam` + ADRs de IDs (0014) e JWT (0015) | T0.02 | 0014, 0015 | ✅ |
| T0.04 | PRD (`prd.md`) + Spec (`spec.md`) completa do módulo `tenancy` + ADRs de Tenant ativo (0016) e RLS (0017) | T0.03 | 0016, 0017 | ✅ |
| T0.05 | PRD (`prd.md`) + Spec (`spec.md`) completa do módulo `billing` + ADR de evento de pagamento e catálogo (0018) | T0.04 | 0018 | ✅ |
| T0.06 | PRD (`prd.md`) + Spec (`spec.md`) completa do módulo `notifications` | T0.05 | — | ✅ |
| T0.07 | PRD (`prd.md`) + Spec (`spec.md`) completa do módulo `audit` + ADRs de Envelope (0019) e Schema Registry (0020) | T0.06 | 0019, 0020 | ✅ |

## F1 — Fundação e tooling

**Saída da fase:** `pnpm verify` roda lint + typecheck + arch + testes no CI; `docker compose --profile core up` saudável; `GET /health/live` responde.

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| [T1.01](./tasks/T1.01-scaffold-nestjs-fastify.md) | Scaffold NestJS + Fastify + TS strict + pnpm + aliases + `/health/live` | F0 | 0003, 0012 | ✅ |
| [T1.02](./tasks/T1.02-biome-ultracite.md) | Biome + Ultracite + scripts de lint/format | T1.01 | 0003 | ✅ |
| [T1.03](./tasks/T1.03-vitest-setup.md) | Vitest + SWC: projetos unit / int / e2e + setups | T1.01 | 0003 | ✅ |
| [T1.04](./tasks/T1.04-lefthook-commitlint.md) | Lefthook (pre-commit, commit-msg, pre-push) + Conventional Commits | T1.02, T1.03 | — | ✅ |
| [T1.05](./tasks/T1.05-architecture-enforcement.md) | dependency-cruiser com as regras de camadas/módulos + `pnpm arch:check` | T1.01 | 0010 | ✅ |
| [T1.06](./tasks/T1.06-docker-compose.md) | Docker Compose com profiles e healthchecks + `.env.example` completo | T1.01 | 0003, 0004, 0006, 0011, 0012, 0013, 0015, 0020, 0021 | ✅ |
| [T1.07](./tasks/T1.07-ci-pipeline.md) | CI (GitHub Actions): `verify` + int/e2e com compose `core` + Dependabot | T1.02–T1.06 | — | ✅ |
| [T1.08](./tasks/T1.08-agents-md-refresh.md) | Atualizar comandos reais no AGENTS.md + AGENTS.md aninhados por camada (ADRs 0001–0020) | T1.07 | 0002, 0014–0020 | ✅ |
| [T1.09](./tasks/T1.09-project-initializer.md) | Script de inicialização de novo projeto (`pnpm init:project`): renomeação, `.env` + chaves `Ed25519` e `MFA_ENCRYPTION_KEY` + reset do roadmap | T1.06, T1.08 | 0012, 0015 | ✅ |

## F2 — `src/shared/core` (blocos de DDD, zero framework)

**Saída da fase:** blocos com 100% de cobertura unitária; `arch:check` garante zero import de framework.

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| [T2.01](./tasks/T2.01-either-domain-error.md) | `Either` (left/right + helpers) + `DomainError` + `common-errors` | F1 | 0026, 0028 | ✅ |
| [T2.02](./tasks/T2.02-unique-entity-id-entity-value-object.md) | `UniqueEntityID` (UUIDv7) + `Entity` + `ValueObject` | T2.01 | 0014, 0027 | ✅ |
| [T2.03](./tasks/T2.03-aggregate-root-domain-events.md) | `AggregateRoot` + `DomainEvent` + registro/dispatch de domain events | T2.02 | 0009, 0025 | ✅ |
| [T2.04](./tasks/T2.04-watched-list.md) | `WatchedList` | T2.02 | — | ✅ |
| [T2.05](./tasks/T2.05-integration-event-envelope-contract.md) | Envelope `IntegrationEvent` versionado + convenção de tópicos + helper de definição de contrato (`defineIntegrationEventContract` Zod + tipo) | T2.03 | 0008, 0014, 0019, 0020, 0023, 0024 | ✅ |

## F3 — `src/shared/infra` (plataforma)

**Saída da fase:** app sobe com config validada, erros i18n em Problem Details, `/docs` (Scalar), Prisma + UoW + Outbox, Mongo, Redis, observabilidade, rate limit e resiliência; infra de testes isolados funcionando.

> Detalhada em 2026-11-08. T3.05 e T3.08 foram quebradas em `a/b/c` para caber em PRs de até ~400 linhas. O isolamento por worker de cada banco nos testes de integração passou para a task que traz o banco (T3.05a, T3.06, T3.07); a T3.11 cuida do e2e, dos fakes e das factories. **ADRs:** [0029](../decisions/0029-formato-do-erro-http-e-either-para-http.md) (formato do erro HTTP + `Either` → HTTP) aceito em 2026-11-23; [0031](../decisions/0031-papel-de-runtime-postgres-sem-bypassrls.md) (papel de runtime do PostgreSQL sem `SUPERUSER`/`BYPASSRLS`) aceito em 2026-11-28. [0030](../decisions/0030-contrato-do-unit-of-work.md) (contrato do `UnitOfWork`) aceito em 2026-11-28. [0032](../decisions/0032-portas-de-logging-em-shared-application.md) (portas de logging em `src/shared/application`, complementa o 0013) aceito em 2026-11-28.

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| [T3.01](./tasks/T3.01-env-module.md) | `EnvModule` (Zod), falha rápida no boot | F2 | 0003, 0012, 0013 | ✅ |
| [T3.02](./tasks/T3.02-http-layer-problem-details.md) | Camada HTTP: Fastify, Helmet, CORS, `GlobalDomainExceptionFilter` (Problem Details), mapeamento `Either` → HTTP + `src/shared/infra/AGENTS.md` | T3.01 | 0013, 0026, 0029 | ✅ |
| [T3.03](./tasks/T3.03-i18n.md) | i18n (`en`, `pt-BR`) integrado ao filtro + teste que garante paridade de chaves e placeholders | T3.02 | — | ✅ |
| [T3.04](./tasks/T3.04-zod-validation-openapi-scalar.md) | Validação Zod (`nestjs-zod`) + OpenAPI + Scalar em `/docs` | T3.02, T3.03 | 0003, 0012, 0014 | ✅ |
| [T3.05a](./tasks/T3.05a-prisma-module-outbox-schema.md) | `PrismaModule` (Prisma 7) + schema `outbox_events` + papel de runtime sem `BYPASSRLS` + schema PG isolado por worker (int) | T3.01 | 0003, 0007, 0014, 0017, 0031 | ✅ |
| [T3.05b](./tasks/T3.05b-request-context-als.md) | `RequestContext` (`AsyncLocalStorage`) + `x-correlation-id` por requisição | T3.02 | 0009, 0013, 0016, 0019 | ✅ |
| [T3.05c](./tasks/T3.05c-prisma-unit-of-work.md) | `UnitOfWork` + `PrismaUnitOfWork` (ALS do `tx`, dispatch de Domain Events, Outbox + `pg_notify`, `app.current_tenant_id` para RLS) | T3.05a, T3.05b | 0007, 0009, 0017, 0019, 0023, 0025, 0030 | ✅ |
| [T3.06](./tasks/T3.06-mongo-read-module.md) | `MongoReadModule` + `MongoReadService` + registro/sincronização de índices de views + DB Mongo isolado por worker (int) | T3.01 | 0003, 0011 | ✅ |
| [T3.07](./tasks/T3.07-redis-cache-lock.md) | `RedisModule` + `CacheGateway` adapter + `DistributedLockService` + prefixo Redis isolado por worker (int) | T3.01 | 0003, 0012, 0016 | ✅ |
| [T3.08a](./tasks/T3.08a-canonical-logging.md) | Logging: `nestjs-pino`, Canonical Log Line HTTP, `LoggerPort` / `LogContextPort`, redact, sampling e logs de ciclo de vida | T3.02, T3.05b | 0006, 0013, 0032 | ✅ |
| [T3.08b](./tasks/T3.08b-opentelemetry-tracing.md) | OTel `instrumentation.ts` (HTTP, Nest, Prisma, Mongo, Redis) + `traceId`/`spanId` nos logs | T3.08a, T3.05a, T3.06, T3.07 | 0006, 0012, 0013 | ✅ |
| [T3.08c](./tasks/T3.08c-metrics-health-ready.md) | `/metrics` (`@prometheus-io/client`) + `/health/ready` (PostgreSQL, MongoDB, Redis) | T3.05a, T3.06, T3.07, T3.08a | 0006, 0013, 0033 | ✅ |
| [T3.08d](./tasks/T3.08d-otlp-logs-loki.md) | Logs via OTLP para o Loki (`otel-lgtm`) + correlação Log ↔ Trace no Grafana | T3.08a, T3.08b | 0006, 0013, [0034](../decisions/0034-transporte-de-logs-stdout-e-otlp-opcional.md) | ✅ |
| [T3.09](./tasks/T3.09-distributed-rate-limiting.md) | Rate limiting distribuído (Redis) por IP / usuário / organização (`OrganizationRateLimitPolicy`) | T3.07, T3.03 | 0013, 0016, 0018 | ✅ |
| [T3.10](./tasks/T3.10-resilience-module.md) | `ResilienceModule` + `ResilienceRegistry` (`cockatiel`) + `@Resilient` + métricas/logs de breaker + `503` | T3.08a, T3.08c | 0005, 0013, [0035](../decisions/0035-integracao-externa-indisponivel-responde-503.md) | ✅ |
| [T3.11](./tasks/T3.11-test-infrastructure.md) | Infra de testes: e2e isolado por arquivo, `createTestApp`, fakes (`FakeUnitOfWork`, cache, lock) com testes de contrato e base de factories | T3.05c, T3.06, T3.07 | 0009, 0011, 0025 | ✅ |

## F4 — Eventos no PostgreSQL, worker e projectors

**Saída da fase:** teste e2e prova o pipeline Command → Outbox e entregas → worker → subscriber no Postgres (exatamente uma vez) e projector no Mongo (idempotente), com retry, `FAILED` e ordem por chave.

> Replanejada em 2026-12-29 pelo [ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md): os Integration Events passam a ser entregues por uma fila no próprio PostgreSQL (`event_deliveries`), sem Kafka. A T4.01a fica como histórico e o código dela sai na T4.08; a T4.03a foi revisada. T4.01b, T4.02, T4.03b, T4.04a, T4.04b, T4.05a, T4.05b e T4.06 foram canceladas e os arquivos removidos (continuam no histórico do git).
>
> **Detalhada em 2026-12-29.** T4.07b, T4.10, T4.11 e T4.12 foram quebradas para caber em PRs de até ~400 linhas: T4.07b/c (docs de arquitetura × specs dos módulos), T4.10a/b (decorators e registro × fan-out no UoW), T4.11a/b/c (fila × executor e ronda × `LISTEN`) e T4.12a/b (observabilidade × limpeza e redrive). A T4.07c revelou o [ADR-0040](../decisions/0040-projector-com-varios-documentos-por-evento.md) (✅ Aceito em 2026-12-30), que ampliou o escopo da T4.13, por isso dividida em T4.13a (bases e subscriber) e T4.13b (grupo e manutenção). A T4.14 revelou o [ADR-0041](../decisions/0041-modulo-http-separado-do-modulo-do-contexto.md) (✅ Aceito em 2026-12-30). **F4 concluída em 2026-12-30.** **Paralelismo:** depois da T4.07a, T4.07b, T4.08 e T4.09 andam juntas; depois da T4.09, T4.10a e T4.11a; depois da T4.11b, T4.11c, T4.12a e T4.13a (a T4.12b só precisa de T4.09 e T4.03a).

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| [T4.01a](./tasks/T4.01a-kafka-producer-admin.md) | Kafka: producer idempotente atrás de `EventBusGateway`, admin de tópicos (`ensureTopics` + `.dlq`), `KAFKA_TOPIC_PREFIX` (isolamento por arquivo nos testes) + CI com `messaging` | F3 | 0004, 0011, 0012, 0021 | ✅ |
| T4.07a | Aceitar o ADR-0039: status e índice dos ADRs, `AGENTS.md` (raiz e pastas), ROADMAP da F4, tasks canceladas removidas, T4.03a revisada e notas nos docs de arquitetura | T4.01a | 0039 | ✅ |
| [T4.07b](./tasks/T4.07b-architecture-docs-postgres-queue.md) | Reescrever `04-cqrs-and-events.md` e atualizar os demais docs de arquitetura, `ARCHITECTURE.md`, `docs/README.md`, catálogo de eventos (nome persistido de cada consumidor) e glossário | T4.07a | 0019, 0023, 0038, 0039 | ✅ |
| [T4.07c](./tasks/T4.07c-module-specs-postgres-queue.md) | Specs e PRDs dos 5 módulos: cada projector como `StateProjector` (chave + fonte do estado) ou `AppendProjector`, subscribers sem `processed_events`, fim do `$inc` derivado de payload | T4.07b | 0018, 0038, 0039 | ✅ |
| [T4.08](./tasks/T4.08-remove-kafka.md) | Remover o Kafka: código de `messaging/kafka/`, dependência, Redpanda e profile `messaging` no compose e no CI, `.env.example` e `EnvModule`, regra e fixtures do dependency-cruiser, `test/support/kafka.ts`, `EventBusGateway` e tabela de comandos do `AGENTS.md` | T4.07a | 0011, 0021, 0039 | ✅ |
| [T4.09](./tasks/T4.09-outbox-and-event-deliveries-schema.md) | Schema: enxugar `outbox_events` (sai o que era do relay; `topic` → `event_name`) e criar `event_deliveries` (migration, índices parciais, FK `RESTRICT`, grants do papel de runtime, sem RLS); contrato sem `topic`/`dlqTopic` | T4.07a | 0014, 0017, 0019, 0031, 0039 | ✅ |
| [T4.10a](./tasks/T4.10a-consumer-decorators-and-registry.md) | Decorators `@IntegrationEventConsumer` / `@OnIntegrationEvent` (`orderingKey`), registro `IntegrationEventSubscriptions` com validação no boot e snapshot de JSON Schema por `(eventName, schemaVersion)` | T4.09 | 0019, 0023, 0038, 0039 | ✅ |
| [T4.10b](./tasks/T4.10b-delivery-fan-out-unit-of-work.md) | Fan-out de entregas no `PrismaUnitOfWork` (Outbox → entregas → `pg_notify`) e no `FakeUnitOfWork`, com a suíte de contrato | T4.10a | 0014, 0030, 0039 | ✅ |
| [T4.03a](./tasks/T4.03a-worker-entrypoint.md) | Entrypoint de worker (`main.worker.ts`, `WorkersModule`, probes + `/metrics` em `WORKER_PORT`) + `RUN_WORKERS_IN_API` | T4.08 | 0006, 0012, 0013, 0033, 0039 | ✅ |
| [T4.11a](./tasks/T4.11a-delivery-queue-claim-lease.md) | Fila `EventDeliveryQueue`: claim com *lease* e ordem por chave (`SKIP LOCKED`), `DELETE` guardado, backoff e `FAILED`, com testes de concorrência | T4.09 | 0030, 0039 | ✅ |
| [T4.11b](./tasks/T4.11b-delivery-executor-and-loop.md) | Executor (`RequestContext` `SYSTEM`, validação do envelope, `UnitOfWork`, timeout) e ronda do worker + `drainEventDeliveries()` para testes | T4.11a, T4.10b, T4.03a | 0017, 0019, 0030, 0039 | ✅ |
| [T4.11c](./tasks/T4.11c-listen-notify-and-graceful-shutdown.md) | Despertar por `LISTEN/NOTIFY` (conexão `pg` dedicada, reconexão com backoff, esvaziamento ao reconectar), coalescência e encerramento gracioso | T4.11b | 0013, 0039 | ✅ |
| [T4.12a](./tasks/T4.12a-delivery-observability.md) | Observabilidade: linha canônica `event.delivery.*`, span CONSUMER, métricas da fila e painel do Grafana | T4.11b | 0006, 0013, 0032, 0039 | ✅ |
| [T4.12b](./tasks/T4.12b-outbox-cleanup-and-redrive.md) | Operação: limpeza do Outbox em lotes (`OUTBOX_RETENTION_DAYS`) e `pnpm events:redrive` | T4.09, T4.03a | 0012, 0013, 0039 | ✅ |
| [T4.13a](./tasks/T4.13a-state-and-append-projectors.md) | `StateProjector` + `AppendProjector` (Mongo) e padrão de subscriber sem classe base | T4.11b, T3.06 | 0030, 0038, 0039 | ✅ |
| [T4.13b](./tasks/T4.13b-group-projector-and-maintenance.md) | Projector de grupo (vários documentos por evento) e handlers de manutenção no `AppendProjector` | T4.13a | 0039, 0040 | ✅ |
| [T4.14](./tasks/T4.14-event-pipeline-e2e.md) | Teste e2e do pipeline completo (exatamente uma vez, idempotência, `FAILED`, redrive e ordem) com um módulo `example` descartável | T4.11c, T4.12a, T4.12b, T4.13a | 0030, 0038, 0039, 0041 | ✅ |

## F5 — Gateways compartilhados e integrações

**Saída da fase:** adapters reais + fakes para teste; autenticação/autorização base pronta.

> **Detalhada em 2026-12-30.** T5.01, T5.03, T5.04 e T5.06 foram quebradas para caber em PRs de até ~400 linhas. O detalhamento revelou três decisões, aceitas no mesmo dia: [0042](../decisions/0042-guards-de-autenticacao-e-portas-de-autorizacao.md) (guards e portas de autorização), [0043](../decisions/0043-contrato-do-payment-gateway.md) (contrato do `PaymentGateway`) e [0044](../decisions/0044-envio-e-templates-de-email.md) (e-mail e templates). **Paralelismo:** T5.01a, T5.02 e T5.04a podem começar já; T5.04b e T5.05 andam juntas depois dela.

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| [T5.01a](./tasks/T5.01a-password-hasher-and-cipher.md) | Hash de senha (`Argon2Hasher`) e cifra simétrica (`AesGcmCipher`) | F3 | 0010, 0015 | ✅ |
| [T5.01b](./tasks/T5.01b-jwt-encrypter.md) | `JwtEncrypter`: access token EdDSA (Ed25519) com rotação de chaves | T5.01a | 0014, 0015 | ✅ |
| [T5.02](./tasks/T5.02-s3-storage.md) | `S3StorageAdapter`, URLs pré-assinadas e `FakeStorage` | T3.10 | 0005, 0011, 0021, 0035, [0045](../decisions/0045-url-publica-de-arquivos-e-erros-do-storage.md) | ✅ |
| [T5.03a](./tasks/T5.03a-mail-gateway-smtp.md) | `MailGateway`, adapter SMTP (`nodemailer`) e `FakeMail` | T5.02 | 0005, 0035, 0044 | ✅ |
| [T5.03b](./tasks/T5.03b-mail-templates-i18n.md) | Templates de e-mail transacionais em `en` e `pt-BR` | T5.03a, T3.03 | 0044 | ✅ |
| [T5.04a](./tasks/T5.04a-payment-gateway-contract.md) | Contrato `PaymentGateway`, factory e `FakePaymentGateway` | T3.10 | 0005, 0035, 0043 | ✅ |
| [T5.04b](./tasks/T5.04b-stripe-adapter.md) | Adapter do Stripe e ACL | T5.04a | 0005, 0035, 0043 | ✅ |
| [T5.05](./tasks/T5.05-asaas-adapter.md) | Adapter do Asaas e ACL ([conferência no sandbox](./tasks/T5.05-asaas-adapter.md#conferência-manual-no-sandbox-pendente) pendente) | T5.04a | 0005, 0035, 0043 | ✅ |
| [T5.06a](./tasks/T5.06a-jwt-auth-guard.md) | `JwtAuthGuard` global, `@Public()` e `@CurrentUser()` | T5.01b, T3.07 | 0015, 0016, 0029, 0042 | ✅ |
| [T5.06b](./tasks/T5.06b-tenant-context-guard.md) | `TenantContextGuard` e `@CurrentTenant()` | T5.06a | 0016, 0017, 0042 | ✅ |
| [T5.06c](./tasks/T5.06c-casl-policies-guard.md) | `TenantAbilityFactory`, `@CheckPolicies()` e `PoliciesGuard` (CASL) | T5.06b | 0010, 0016, 0017, 0042 | ✅ |
| [T5.06d](./tasks/T5.06d-versioned-permission-cache.md) | Cache de permissões versionado por organização e limite de consultas de vínculo por usuário | T5.06b | 0016, 0042, 0046 | ✅ |

## F6 — Módulo `iam` (módulo de referência)

**Saída da fase:** iam completo com testes nos 3 níveis; **skills e geradores extraídos e validados**. PRD: [iam/prd.md](../modules/iam/prd.md) · Spec: [iam/spec.md](../modules/iam/spec.md).

> **Detalhada em 2027-01-01.** As 10 tasks viraram 28 para caber em PRs de até ~400 linhas. O detalhamento revelou quatro decisões, aceitas em 2027-01-02: [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md) (operações atômicas no Redis), [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) (sessões e refresh tokens), [0049](../decisions/0049-injecao-de-facades-entre-modulos.md) (Facades entre módulos) e [0050](../decisions/0050-jobs-periodicos-no-worker.md) (jobs periódicos).
>
> **Ordem:** os IDs não seguem a ordem de execução. A T6.03d vem antes da T6.03c, e a T6.08 antes de T6.04c, T6.06b e T6.07c. O desafio de login (T6.04b) vem antes de ativar o MFA (T6.04c), e o login de conta em exclusão (T6.07a) antes do pedido de exclusão (T6.07b): nenhum merge deixa uma conta com MFA ou em exclusão entrar só com a senha. **Paralelismo:** T6.01a e T6.04a podem começar já; depois da T6.02a, T6.02b, T6.03a, T6.06a e T6.09. **E-mails:** nenhum é enviado antes da T9.03; até lá, tokens e códigos são lidos no Outbox.

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| [T6.01a](./tasks/T6.01a-user-value-objects.md) | Value objects do usuário: `Email`, `UserName`, `Password` e `SupportedLocale` | F4, F5 | 0014, 0026 | ✅ |
| [T6.01b](./tasks/T6.01b-user-aggregate.md) | Agregado `User` e máquina de estados da conta | T6.01a | 0009, 0014 | ✅ |
| [T6.02a](./tasks/T6.02a-users-persistence-and-iam-module.md) | Tabela `users`, `PrismaUsersRepository` e `IamModule` | T6.01b | 0014, 0030, 0031, 0041 | 📝 |
| [T6.02b](./tasks/T6.02b-atomic-ephemeral-state-and-one-time-tokens.md) | Operações atômicas no `CacheGateway` e tokens de uso único | T6.02a | [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md) | 📝 |
| [T6.02c](./tasks/T6.02c-register-user.md) | `RegisterUser` ponta a ponta | T6.02b | 0019, 0023, 0030, 0039, 0041, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md) | 📝 |
| [T6.02d](./tasks/T6.02d-verify-and-resend-email.md) | `VerifyEmail` e `ResendVerificationEmail` | T6.02c | 0030, 0039, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md) | 📝 |
| [T6.03a](./tasks/T6.03a-session-aggregate-and-persistence.md) | Agregado `Session`, tabelas e repositório | T6.02a | 0014, 0030, [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | 📝 |
| [T6.03b](./tasks/T6.03b-authenticate-with-password.md) | Login com senha e emissão de tokens | T6.02d, T6.03a | 0015, 0030, 0042, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md), [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | 📝 |
| [T6.03c](./tasks/T6.03c-refresh-token-rotation.md) | Rotação do refresh token e detecção de reuso | T6.03b, T6.03d | 0015, 0030, [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | 📝 |
| [T6.03d](./tasks/T6.03d-session-management.md) | Logout, lista de sessões e encerramento de dispositivos | T6.03b | 0030, 0042, [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | 📝 |
| [T6.04a](./tasks/T6.04a-totp-gateway.md) | `TotpGateway`: códigos TOTP conforme a RFC 6238 | F5 | 0010, 0015 | 📝 |
| [T6.04b](./tasks/T6.04b-mfa-login-challenge.md) | Login em duas etapas com TOTP | T6.03b, T6.04a | 0015, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md) | 📝 |
| [T6.04c](./tasks/T6.04c-enable-mfa-totp.md) | Configurar e ativar o MFA | T6.04b, T6.03d, T6.08 | 0030, 0039, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md), [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | 📝 |
| [T6.04d](./tasks/T6.04d-mfa-email-otp.md) | Código de MFA por e-mail | T6.04b | 0039, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md) | 📝 |
| [T6.04e](./tasks/T6.04e-disable-mfa.md) | Desativar o MFA | T6.04c, T6.04d | 0030, 0039 | 📝 |
| [T6.05a](./tasks/T6.05a-password-reset.md) | Recuperação de senha | T6.03d, T6.02b | 0030, 0039, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md), [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | 📝 |
| [T6.05b](./tasks/T6.05b-change-password.md) | Troca de senha autenticada | T6.05a | 0030, [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | 📝 |
| [T6.06a](./tasks/T6.06a-avatar-upload-url.md) | URL de upload do avatar | T6.02a | 0045 | 📝 |
| [T6.06b](./tasks/T6.06b-update-user-profile.md) | Atualizar o perfil | T6.06a, T6.08 | 0030, 0039, 0045 | 📝 |
| [T6.06c](./tasks/T6.06c-avatar-cleanup.md) | Limpeza de avatares antigos e abandonados | T6.06b | 0038, 0039, 0045 | 📝 |
| [T6.07a](./tasks/T6.07a-cancel-account-deletion.md) | Login de conta em exclusão e cancelamento | T6.03b, T6.04b | 0030, 0039, [0047](../decisions/0047-operacoes-atomicas-para-estado-efemero-no-redis.md) | 📝 |
| [T6.07b](./tasks/T6.07b-request-account-deletion.md) | Pedido de exclusão de conta | T6.07a, T6.04d, T6.03d | 0030, 0039, [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md), [0049](../decisions/0049-injecao-de-facades-entre-modulos.md) | 📝 |
| [T6.07c](./tasks/T6.07c-anonymize-expired-accounts.md) | Anonimização das contas vencidas | T6.07b, T6.06c, T6.08 | 0030, 0039, 0045 | 📝 |
| [T6.07d](./tasks/T6.07d-periodic-job-and-anonymization-schedule.md) | Jobs periódicos: anonimização de contas e limpeza de sessões | T6.07c | 0041, [0048](../decisions/0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md), [0050](../decisions/0050-jobs-periodicos-no-worker.md) | 📝 |
| [T6.08](./tasks/T6.08-user-profile-projector-and-query.md) | `UserProfileProjector` e `GET /me` | T6.02d | 0038, 0039, 0041 | 📝 |
| [T6.09](./tasks/T6.09-iam-facade.md) | `IamFacade` | T6.02a | 0045, [0049](../decisions/0049-injecao-de-facades-entre-modulos.md) | 📝 |
| [T6.10a](./tasks/T6.10a-extract-write-side-skills.md) | Skills `create-module` e `create-command` | T6.01a a T6.09 | 0002, 0041 | 📝 |
| [T6.10b](./tasks/T6.10b-extract-read-side-skills.md) | Skills `create-query-projector` e `add-integration-event` | T6.10a | 0002, 0038, 0039, 0040 | 📝 |

## F7 — Módulo `billing`

PRD: [billing/prd.md](../modules/billing/prd.md) · Spec: [billing/spec.md](../modules/billing/spec.md). **Primeiro módulo construído com as skills**: registrar atritos e melhorar as skills.

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| T7.01 | Domínio: Catálogo declarativo `plans.catalog.ts` (`FREE` + `FLAT_RATE`), `Plan`, `Subscription`, `Invoice`, `Money`, `SubscriptionDomainFactory`, `SubscriptionPricingStrategy` e `ProrationCalculator` + RLS migrations | F6 | 0014, 0017, 0018 | ☐ |
| T7.02 | Seed idempotente do catálogo de planos + `ListAvailablePlansQuery` (`GET /billing/plans`) + subscribers `OnOrganizationCreatedSubscriber` (assinatura `Free` local) e `OnOrganizationDeletedSubscriber` | T7.01 | 0018, 0039 | ☐ |
| T7.03 | `CreateCheckoutSessionCommand` (`PaymentGatewayFactory`: Stripe / Asaas) | T7.01, T5.04b | 0005 | ☐ |
| T7.04 | `ChangeSubscriptionPlanCommand` (proteção de downgrade contra quota + pró-rata) + `CancelSubscriptionCommand` (`cancelAtPeriodEnd`) + `ReactivateSubscriptionCommand` | T7.02 | 0018 | ☐ |
| T7.05 | `ProcessPaymentWebhookCommand` (assinatura criptográfica + idempotência `payment_webhook_events` + emissão de `billing.invoice.paid.v1`, `billing.invoice.payment_failed.v1` e `billing.subscription.updated.v1`) | T7.02, T5.05 | 0018 | ☐ |
| T7.06 | `BillingOverviewProjector` + `GetBillingOverviewQuery` | T7.02 | 0018, 0039 | ☐ |
| T7.07 | `BillingFacade` (`checkFeatureQuota`, `hasFeatureFlag`, `getOrganizationRateLimitRpm` com cache Redis) | T7.02 | 0018 | ☐ |
| T7.08 | Job de encerramento no Asaas: `cancelSubscription({ immediately: true })` em `currentPeriodEnd` quando `cancelAtPeriodEnd`, e prazo máximo de `PAST_DUE` | T7.04, T7.05, T6.07d | 0043, 0050 | ☐ |

## F8 — Módulo `tenancy`

PRD: [tenancy/prd.md](../modules/tenancy/prd.md) · Spec: [tenancy/spec.md](../modules/tenancy/spec.md).

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| T8.01 | Domínio: `Organization`, `Slug`, `Membership`, `OrganizationMemberList` (`WatchedList`), `Role`, `PermissionRule`, `Invite`, `RoleDomainFactory` (Owner + Member) + invariantes + RLS migrations | F7 | 0014, 0017 | ☐ |
| T8.02 | `CreateOrganization` + `UpdateOrganization` (`requireMfa`) + `DeleteOrganization` | T8.01 | 0016, 0017 | ☐ |
| T8.03 | Cargos customizados (`CreateCustomRole`, `UpdateRolePermissions`, `DeleteCustomRole` com bloqueio de cargo em uso) + invalidação de cache Redis | T8.02, T5.06d | 0046 | ☐ |
| T8.04 | Membros: `AssignRolesToMember` + `TransferOwnership` + `RemoveMember` + `LeaveOrganization` + `OnUserAnonymizedSubscriber` + `PermissionCacheSubscriber` | T8.02, T5.06d | 0039, 0046 | ☐ |
| T8.05 | Convites: `InviteMember` (`BillingFacade`) + `ResendInvite` + `CancelInvite` (CASL Nível 2) + `AcceptInvite` (`UnitOfWork`) + `GetInvitePreviewByToken` | T8.02, T7.07 | — | ☐ |
| T8.06 | CASL + RLS ponta a ponta: hidratação Redis, guard Nível 1 (`requireMfa`), `subject()` Nível 2, suíte de testes de tentativa de vazamento cross-tenant | T8.03, T5.06c, T5.06d | 0016, 0017, 0046 | ☐ |
| T8.07 | `OrganizationMembersProjector` + `MemberProfilesProjector` + `OrganizationRolesProjector` + queries (`ListMyOrganizations`, `GetOrganizationDetails`, `FetchOrganizationMembers`, `FetchOrganizationRoles`) | T8.02 | 0039, 0040 | ☐ |
| T8.08 | `TenancyFacade` (`getMemberAuthorizationContext`, `getOrganizationSummary`, `getOrganizationsWhereUserIsSoleOwner`, `getOrganizationOwnerUserIds`, `countActiveMembers`) + remover o módulo provisório da `TenancyFacade` criado na T6.07b | T8.02 | 0049 | ☐ |

## F9 — Módulo `notifications`

PRD: [notifications/prd.md](../modules/notifications/prd.md) · Spec: [notifications/spec.md](../modules/notifications/spec.md).

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| T9.01 | Domínio (`Notification`, `NotificationPreference`, `NotificationCategory`) + Commands (`SendNotification`, `MarkNotificationAsRead`, `MarkAllNotificationsAsRead`, `UpdateNotificationPreferences`) + `GetNotificationPreferencesQuery` | F8 | 0014 | ☐ |
| T9.02 | `NotificationsInboxProjector` (`user_notifications_views` + `user_notification_counters_views` + TTL 90d) + `FetchUserNotificationsQuery` (i18n tardia + cursor) | T9.01 | 0039, 0040 | ☐ |
| T9.03 | Subscribers: `TransactionalAuthEmailsSubscriber`, `OrganizationInviteEmailSubscriber`, `SecurityAlertsNotificationSubscriber`, `BillingAlertsNotificationSubscriber`, `TeamActivityNotificationSubscriber` e `OnUserAnonymizedNotificationsSubscriber` | T9.01, T5.03b | 0005, 0039 | ☐ |

## F10 — Módulo `audit`

PRD: [audit/prd.md](../modules/audit/prd.md) · Spec: [audit/spec.md](../modules/audit/spec.md).

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| T10.01 | `AuditLogSanitizer` + `OrganizationAuditLogProjector` (governado por `BillingFacade.getOrganizationAuditLogPolicy` e `TenancyFacade.auditLogsEnabled` + anonimização LGPD + TTL dinâmico `expiresAt`) + `PersonalSecurityAuditLogProjector` | F8 | 0018, 0019, 0039, 0040 | ☐ |
| T10.02 | `FetchOrganizationAuditLogsQuery` (CASL `read AuditLog` + feature flag `audit_logs` + filtros + cursor) + `FetchMySecurityLogsQuery` (`/me/security-logs`) | T10.01 | 0016, 0018 | ☐ |

## F11 — Hardening e entrega

| ID | Task | Depende de | ADRs | Status |
|---|---|---|---|---|
| T11.01 | Ferramenta de rebuild/replay de views do Mongo | F10 | — | ☐ |
| T11.02 | Revisão final de docs + validação das skills (implementar uma feature nova só com elas) | F10 | — | ☐ |
| T11.03 | CLI externo `create-arqon-app` (`pnpm create arqon-app`) + README de onboarding (do `create` ao primeiro endpoint em < 15 min) | T11.02 | 0012 | ☐ |

