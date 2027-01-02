# Registro de Decisões Arquiteturais (ADRs)

Este é o **lugar único** para entender *por que* o boilerplate é como é. Leia o ADR antes de questionar uma escolha; para mudar uma decisão, crie um novo ADR que substitua o anterior.

- **Template:** [`_template.md`](./_template.md)
- **Como escrever:** skill [`write-adr`](../../.agents/skills/write-adr/SKILL.md)
- **Regra de ouro:** um ADR **Aceito** prevalece sobre `docs/architecture/*`. Um ADR **Proposto** bloqueia as tasks que dependem dele.

## Índice

| # | Decisão | Status | Bloqueia | Data |
|---|---|---|---|---|
| [0001](./0001-registrar-decisoes-com-adrs.md) | Registrar decisões com ADRs | ✅ Aceito | — | 2026-10-30 |
| [0002](./0002-documentacao-e-fluxo-para-ia.md) | Documentação e fluxo de trabalho para IA | ✅ Aceito | — | 2026-10-30 |
| [0003](./0003-runtime-versoes-e-package-manager.md) | Runtime, versões-base e package manager | ✅ Aceito | — | 2026-10-30 |
| [0004](./0004-cliente-kafka.md) | Cliente Kafka (`@confluentinc/kafka-javascript`) | ♻️ Substituído por 0039 | — | 2026-10-31 |
| [0005](./0005-biblioteca-de-resiliencia.md) | Biblioteca de resiliência (`cockatiel` + `@Resilient`) e Provider Factory sem fallback automático | ✅ Aceito | — | 2026-10-31 |
| [0006](./0006-observabilidade.md) | Observabilidade: 100% OpenTelemetry + Pino + Prometheus + Grafana (`otel-lgtm`) | ✅ Aceito | — | 2026-10-31 |
| [0007](./0007-outbox-relay.md) | Outbox Relay: `LISTEN / NOTIFY` + Fallback Polling de 60s (`FOR UPDATE SKIP LOCKED`) | ♻️ Substituído por 0039 | — | 2026-10-31 |
| [0008](./0008-idempotencia-de-consumers.md) | Idempotência co-localizada com o efeito (`BaseProjector` no Mongo + `processed_events` no PG) | ♻️ Substituído por 0039 | — | 2026-10-31 |
| [0009](./0009-domain-events-e-unit-of-work.md) | `UnitOfWork` com `AsyncLocalStorage` + Domain Events na tx + `addIntegrationEvent` no Outbox | ✅ Aceito (complementado por 0025) | — | 2026-10-31 |
| [0010](./0010-enforcement-de-arquitetura.md) | Enforcement automático de arquitetura (`dependency-cruiser` + testes) | ✅ Aceito | — | 2026-10-31 |
| [0011](./0011-infraestrutura-local.md) | Infraestrutura local: Docker Compose com profiles (`core`, `messaging`, `mail-storage`, `observability`, `full`) | ✅ Aceito (♻️ parcialmente por 0021 e 0039) | — | 2026-10-31 |
| [0012](./0012-inicializacao-de-novos-projetos.md) | Inicialização de novos projetos (`create-arqon-app` + `pnpm init:project`) | ✅ Aceito | — | 2026-11-01 |
| [0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md) | Estratégia de logging: Canonical Log Lines (Wide Events), taxonomia e controle de custo | ✅ Aceito (complementado por 0032, 0034 e 0039) | — | 2026-11-01 |
| [0014](./0014-identificadores-uuidv7.md) | Padronizar identificadores com UUIDv7 gerados no domínio (`UniqueEntityID`) | ✅ Aceito | — | 2026-11-01 |
| [0015](./0015-jwt-assimetrico-eddsa-ed25519.md) | Assinatura de JWT assimétrica com EdDSA (Ed25519) via `jose` e Refresh Token Rotation | ✅ Aceito (complementado por 0048) | — | 2026-11-01 |
| [0016](./0016-resolucao-tenant-ativo-por-requisicao.md) | Resolução do Tenant ativo por requisição (`:orgId` / `X-Organization-Id` validado no Redis) | ✅ Aceito (complementado por 0042 e 0046) | — | 2026-11-01 |
| [0017](./0017-isolamento-multi-tenant-rls.md) | Isolamento Multi-Tenant com Defesa em Profundidade (Aplicação + CASL + PostgreSQL RLS) | ✅ Aceito | — | 2026-11-01 |
| [0018](./0018-taxonomia-eventos-billing-e-catalogo-planos.md) | Taxonomia de eventos do `billing` (`invoice.paid` + `subscription.updated`) e catálogo `FREE` + `FLAT_RATE` extensível | ✅ Aceito | — | 2026-11-01 |
| [0019](./0019-envelope-integration-event.md) | Envelope padronizado de `IntegrationEvent` preenchido via `AsyncLocalStorage` | ✅ Aceito (complementado por 0023 e 0039) | — | 2026-11-01 |
| [0020](./0020-schema-registry-json-schema.md) | Schema Registry com JSON Schema gerado automaticamente a partir dos contratos Zod | ♻️ Substituído por 0039 | — | 2026-11-01 |
| [0021](./0021-redpanda-e-rustfs-na-infra-local.md) | Infra local: Redpanda (Kafka API + Schema Registry) e RustFS (S3) no lugar de Kafka + Schema Registry separados e MinIO | ✅ Aceito (♻️ parcialmente por 0039) | — | 2026-11-02 |
| [0022](./0022-politica-de-atualizacao-de-dependencias.md) | Atualização automática de dependências só em patch/minor (Dependabot); majors exigem ADR | ✅ Aceito | — | 2026-11-02 |
| [0023](./0023-semantica-de-schema-version.md) | `schemaVersion` é a revisão compatível dentro do tópico `.vN` (recomeça em 1 a cada novo `.vN`) | ✅ Aceito | — | 2026-11-03 |
| [0024](./0024-zod-fora-do-shared-core.md) | Zod fora de `src/shared/core`; schema Zod do envelope e `defineIntegrationEventContract` em `src/shared/contracts/events/` | ✅ Aceito | — | 2026-11-03 |
| [0025](./0025-dispatcher-de-domain-events-por-instancia.md) | Domain Events guardados no agregado + `DomainEventDispatcher` de instância (sem `DomainEvents` estático) | ✅ Aceito | — | 2026-11-03 |
| [0026](./0026-domain-error-nao-estende-error.md) | `DomainError` não estende `Error` (valor puro devolvido em `Left`, nunca lançado) | ✅ Aceito | — | 2026-11-03 |
| [0027](./0027-uuidv7-com-biblioteca-uuid.md) | Gerar UUIDv7 com a biblioteca `uuid` (monotônica), importada só por `UniqueEntityID` | ✅ Aceito | — | 2026-11-03 |
| [0028](./0028-verify-com-gate-de-cobertura.md) | `pnpm verify` roda `test:cov` com gate 100% de cobertura em `src/shared/core/**` | ✅ Aceito | — | 2026-11-03 |
| [0029](./0029-formato-do-erro-http-e-either-para-http.md) | Erros HTTP em Problem Details (RFC 9457) e `Either` → HTTP via `unwrapOrThrow` | ✅ Aceito (complementado por 0033 e 0035) | — | 2026-11-23 |
| [0030](./0030-contrato-do-unit-of-work.md) | Contrato do `UnitOfWork`: obrigatório em todo Command que altera agregado, rollback em `Left`, locking otimista → `ConcurrencyError`, `addIntegrationEvent(contract, …)` e `execute` aninhado sem savepoint | ✅ Aceito (complementado por 0039) | — | 2026-11-28 |
| [0031](./0031-papel-de-runtime-postgres-sem-bypassrls.md) | Separar papel de migrations (owner) do papel de runtime do PostgreSQL, sem `SUPERUSER`/`BYPASSRLS` | ✅ Aceito | — | 2026-11-28 |
| [0032](./0032-portas-de-logging-em-shared-application.md) | Portas de logging (`LoggerPort` / `LogContextPort`) em `src/shared/application`, não em `src/shared/core` | ✅ Aceito | — | 2026-11-28 |
| [0033](./0033-probes-de-saude-fora-do-problem-details.md) | Probes de saúde (`/health/*`) respondem no formato de probe (`{ status, checks }`), fora do Problem Details | ✅ Aceito | — | 2026-12-19 |
| [0034](./0034-transporte-de-logs-stdout-e-otlp-opcional.md) | Transporte de logs: stdout sempre + envio OTLP opcional (`OTEL_LOGS_EXPORTER`) da linha já serializada, pelo mesmo `NodeSDK` | ✅ Aceito | — | 2026-12-21 |
| [0035](./0035-integracao-externa-indisponivel-responde-503.md) | Integração externa indisponível (circuito aberto, bulkhead, timeout, retries esgotados) responde `503 COMMON.SERVICE_UNAVAILABLE` com `Retry-After` | ✅ Aceito | — | 2026-12-21 |
| [0036](./0036-ordem-por-agregado-no-relay-e-nos-projectors.md) | Ordem por agregado: relay com no máximo um evento por agregado em voo + producer idempotente; projector com guarda `>=` por agregado (`_aggregateVersions`) e tombstone | ♻️ Substituído por 0039 | — | 2026-12-22 |
| [0037](./0037-topologia-de-consumo-kafka-grupo-por-consumidor-retry-e-dlq.md) | Um consumer group por consumidor (`<APP_SLUG>.<consumerName>`), retry em processo com backoff, DLQ `<topic>.dlq` com headers `dlq-*` e handler como `SYSTEM` | ♻️ Substituído por 0039 | — | 2026-12-22 |
| [0038](./0038-posicao-de-projectors-e-subscribers-e-assinatura-de-topicos.md) | Projector em `infra/persistence/mongodb/projectors/`, subscriber em `application/subscribers/`, assinatura por `@IntegrationEventConsumer` + `@OnIntegrationEvent` (sem `presentation/consumers/`) | ✅ Aceito (complementado por 0039 e 0041) | — | 2026-12-22 |
| [0039](./0039-entrega-de-integration-events-por-fila-no-postgres.md) | Entregar Integration Events por fila no PostgreSQL (`event_deliveries`, fan-out no `UnitOfWork`, worker com `LISTEN/NOTIFY` + `SKIP LOCKED`), sem Kafka; projectors relendo estado (`StateProjector` / `AppendProjector`) | ✅ Aceito (complementado por 0040) | — | 2026-12-29 |
| [0040](./0040-projector-com-varios-documentos-por-evento.md) | Projector que afeta vários documentos por evento usa a chave do grupo (`organizationId`, `recipientUserId`) como `orderingKey` e relê os documentos; handlers de manutenção no `AppendProjector` | ✅ Aceito | — | 2026-12-30 |
| [0041](./0041-modulo-http-separado-do-modulo-do-contexto.md) | Separar o módulo HTTP: controllers em `<ctx>-http.module.ts` (só a API carrega) e todo o resto em `<ctx>.module.ts` (API e worker) | ✅ Aceito (complementado por 0049 e 0050) | — | 2026-12-30 |
| [0042](./0042-guards-de-autenticacao-e-portas-de-autorizacao.md) | Guards globais negam por padrão (`@Public()` libera) e leem sessão revogada e permissões por portas em `shared/application/auth/` | ✅ Aceito (complementado por 0046 e 0048) | — | 2026-12-30 |
| [0043](./0043-contrato-do-payment-gateway.md) | Contrato do `PaymentGateway` neutro entre Stripe e Asaas: valor e intervalo, `idempotencyKey`, `Either` e evento de webhook normalizado | ✅ Aceito | — | 2026-12-30 |
| [0044](./0044-envio-e-templates-de-email.md) | E-mail com `nodemailer`, templates tipados em TypeScript e textos no `nestjs-i18n` | ✅ Aceito | — | 2026-12-30 |
| [0045](./0045-url-publica-de-arquivos-e-erros-do-storage.md) | Avatares por URL pública permanente (`S3_PUBLIC_URL`, leitura anônima só em `avatars/`); `4xx` do storage é falha de configuração (`500`) | ✅ Aceito | — | 2026-12-31 |
| [0046](./0046-revogacao-sem-corrida-e-limite-de-consultas-de-vinculo.md) | Versionar o cache de permissões por organização e limitar, por usuário, as consultas de vínculo | ✅ Aceito | — | 2027-01-01 |
| [0047](./0047-operacoes-atomicas-para-estado-efemero-no-redis.md) | Operações atômicas no `CacheGateway` (`setIfAbsent`, `take`, `increment`) para tokens de uso único, limites de tentativas e cooldowns | ✅ Aceito | — | 2027-01-01 |
| [0048](./0048-ciclo-de-vida-da-sessao-e-do-refresh-token.md) | Refresh tokens rotacionados em tabela própria com poda de 7 dias, sessão deslizante, revogação no banco antes da denylist, limpeza periódica e listagem no PostgreSQL | ✅ Aceito | — | 2027-01-01 |
| [0049](./0049-injecao-de-facades-entre-modulos.md) | Injetar Facades entre módulos com `@Global()` no `<ctx>.module.ts` | ✅ Aceito | — | 2027-01-01 |
| [0050](./0050-jobs-periodicos-no-worker.md) | Jobs periódicos de módulo no worker: classe base `PeriodicJob` + `<ctx>-jobs.module.ts` | ✅ Aceito | — | 2027-01-01 |

Legenda: ✅ Aceito · ⏳ Proposto · ❌ Rejeitado · ♻️ Substituído

## Perguntas abertas (viram ADR quando a task correspondente se aproximar)

> Todas as perguntas arquiteturais iniciais foram decididas e convertidas nos ADRs 0001 a 0020. Novas decisões que surgirem durante a implementação das fases devem seguir a skill [`write-adr`](../../.agents/skills/write-adr/SKILL.md).

