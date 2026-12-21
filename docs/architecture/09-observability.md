> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

# 10. Observabilidade Full-Stack (OpenTelemetry + `nestjs-pino` + Prometheus + Grafana LGTM)

1. **Distributed Tracing (OpenTelemetry SDK — ver [ADR-0006](../decisions/0006-observabilidade.md))**:
   - O SDK do OpenTelemetry inicializa antes do NestJS (`instrumentation.ts`), instrumentando automaticamente **Fastify**, **NestJS Core (Controllers/Guards/Interceptors/Pipes)**, **Prisma (PostgreSQL)**, **MongoDB Driver**, **Redis (ioredis)** e **Kafka** (`@confluentinc/kafka-javascript` / propagação de `traceparent` via headers — ver [ADR-0004](../decisions/0004-cliente-kafka.md)).
   - Quando um Command grava um evento no `Outbox`, o `traceparent` atual é salvo junto no registro do Outbox. Quando o `OutboxRelayWorker` publica no Kafka e o **Projector** atualiza a View no **MongoDB**, o trace continua na mesma linha do tempo ponta a ponta no Grafana Tempo!
   - **Implementação (T3.08b):**
     - **Carregamento:** `src/instrumentation.ts` sobe o `NodeSDK` antes do `main`, por preload: `pnpm start` = `node --require ./dist/instrumentation.js dist/main.js`; `pnpm dev` = `nest start --watch --exec "node --require ./dist/instrumentation.js"`. As instrumentações patcheiam `@nestjs/core`, `fastify`, `mongodb` e `ioredis` no primeiro `require`: um import desses antes do SDK desliga os spans em silêncio. O `test/scripts/instrumentation-preload.spec.ts` garante que o preload não carrega nenhum deles e que, depois dele, `ioredis` e o `NestFactory` saem patcheados.
     - **Env:** o preload valida o env com o mesmo `loadEnv()` do `main` (`.env` + schema Zod), já que roda antes do `EnvModule`. `OTEL_SDK_DISABLED=true` desliga tudo (é o default nos testes); env inválida não sobe SDK (o `main` reporta). `service.name` = `OTEL_SERVICE_NAME` (default `${APP_SLUG}-api`). Export OTLP `http/protobuf` em lote para `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`; headers (`OTEL_EXPORTER_OTLP_HEADERS`), sampler e limites seguem as variáveis `OTEL_*` padrão, lidas pelo próprio SDK. Só traces: métricas são a T3.08c e logs via OTLP, a T3.08d.
     - **Instrumentações** (`src/shared/infra/observability/tracing/instrumentations.ts`, lista única de produção e e2e): `http` (span raiz `SERVER`), `@fastify/otel` (span `request` e do handler, e o template da rota no nome do raiz; sem span por hook do Fastify), `nestjs-core` (controller/handler), `@prisma/instrumentation`, `mongodb` e `ioredis` (sem valores de query; argumentos do Redis mascarados).
     - **Shutdown:** o `main.ts` fecha o app e depois chama `shutdownTracing()`, que descarrega os spans pendentes antes de `app.shutdown.completed`.
     - **Logs ↔ traces:** um `mixin` do Pino põe `traceId` e `spanId` do span ativo em toda linha emitida dentro de um span. A linha canônica HTTP usa os ids capturados no `onRequest` (span `request` do `@fastify/otel`, filho do raiz), porque o `onResponse` roda fora do contexto async da requisição. O `traceId` do Problem Details é o do span ativo no filtro.
   - **Como ver um trace em dev:** `pnpm infra:up:full` (ou só o profile `observability`), `pnpm dev`, faça uma requisição e copie o `traceId` da resposta de erro ou da linha de log. No Grafana (`http://localhost:${GRAFANA_PORT}`, default `3001`, `admin`/`admin`), abra **Explore → Tempo** e busque pelo trace ID, ou use o painel "Recent traces" do dashboard **Application — APM overview**. Sem o `otel-lgtm` de pé, a API sobe normal e os spans se perdem sem erro; use `OTEL_SDK_DISABLED=true` para nem instrumentar.
2. **Logs Estruturados e Estratégia de Custo (`nestjs-pino` — ver [ADR-0013](../decisions/0013-estrategia-de-logging-canonical-logs-e-custo.md))**:
   - **Canonical Log Lines (Wide Events):** em vez de espalhar múltiplos `logger.info` por Controller, Use Case e Repository, cada unidade de trabalho emite **1 única linha canônica rica** no encerramento da fronteira, enriquecida durante a execução via `LogContextPort` (`AsyncLocalStorage`).
   - **Os 4 pontos estratégicos de emissão (`info`/`warn`/`error`):**
     1. **Fronteira HTTP (`CanonicalHttpLogInterceptor` + `GlobalDomainExceptionFilter`):** 1 log `event: "http.request.completed"` por requisição (com `method`, `route`, `statusCode`, `durationMs`, `tenantId`, `userId`, `errorCode`, `slow`). Auto-log bruto de entrada/saída do Fastify fica desativado.
     2. **Fronteira Kafka/Outbox (`BaseProjector`, `BaseSubscriber`, `OutboxRelayWorker`):** 1 log por mensagem consumida (`event: "kafka.event.processed" | "kafka.event.skipped_idempotent" | "kafka.event.retry" | "kafka.event.dlq"`). O `OutboxRelayWorker` só loga `info`/`error` em falhas; lotes vazios ou normais ficam em `debug`.
     3. **Fronteira de Resiliência (`ResilienceRegistry`):** loga apenas transições de Circuit Breaker (`resilience.circuit_breaker.opened | half_open | closed`), retries agendados (`resilience.retry.scheduled`) e timeouts (`resilience.timeout`).
     4. **Ciclo de Vida (`main.ts` / `main.worker.ts`):** startup, graceful shutdown e erros fatais de boot.
   - **Regras por camada:**
     - `domain/`: zero Logger.
     - `application/` (Use Cases): permitido apenas `LoggerPort.debug()` (desligado em prod onde `LOG_LEVEL=info`) e `LogContextPort.set({ ... })` para anexar atributos de negócio à linha canônica da requisição/evento.
     - `infra/` (Repositories/Adapters): proibido *log-and-rethrow* (a fronteira loga uma única vez).
   - **Severidade semântica estrita:**
     - `4xx` de negócio (`Either` `Left`) **não é `error`** e não serializa stack trace: sai no Canonical Log como `info` (ou `warn` em `401`/`403`/`429`).
     - `error` é exclusivo para `5xx`, exceções não tratadas, envio para **DLQ**, **Circuit Breaker aberto** ou queda de infra.
   - **Controle de volume e custo em produção:**
     - **Silenciamento de rotas de infra:** `/health/live`, `/health/ready` e `/metrics` não geram log quando `statusCode < 400`.
     - **Tail-based Sampling de leituras:** Commands (mutações), erros (`>= 400`), `warn`/`error` e requisições lentas (`durationMs > LOG_SLOW_THRESHOLD_MS`, default `500ms`) têm **100% de retenção**; Queries `GET`/`HEAD` rápidas `2xx` respeitam `LOG_READ_SAMPLE_RATE` (`1.0` em dev, ex.: `0.1` em prod).
     - **Higiene e Redact:** todo log inclui `{ traceId, spanId, tenantId, userId, event }`; nunca loga `req.body`/`res.body` brutos; strings em metadados são truncadas em 512 chars; dados sensíveis (`password`, `token`, `authorization`, `creditCard`, `secret`) passam por `redact` no Pino.
     - **Baixa cardinalidade no Loki:** apenas `service`, `env` e `level` são indexados como stream labels; `traceId`, `tenantId`, `userId` e `event` permanecem como JSON / Structured Metadata.
   - **Implementação (T3.08a):**
     - **Portas:** `LoggerPort` (só `debug`) e `LogContextPort` (`set`) em `src/shared/application/logging/` ([ADR-0032](../decisions/0032-portas-de-logging-em-shared-application.md)). As implementações são `PinoLoggerAdapter` e `AlsLogContext` (atributos no store do `RequestContext`), em `src/shared/infra/observability/logging/`.
     - **Logger:** um Pino por app (`ROOT_LOGGER`), escrevendo em stdout (`pino-pretty` em `development`), com `level` = `LOG_LEVEL`, `base: { service: OTEL_SERVICE_NAME, env: NODE_ENV }` e `redact` de `password`, `token`, `authorization`, `cookie`, `creditCard` e `secret` (na raiz, em `*.x` e em `*.*.x`, com o valor `[REDACTED]`). O `nestjs-pino` usa esse mesmo logger com `autoLogging: false` e `quietReqLogger`. O `log` do próprio Nest (rotas mapeadas, "application started") sai como `debug`.
     - **Linha HTTP:** é emitida pelo hook `onResponse` do Fastify, registrado em `configureHttpApp`. Por ser hook do Fastify, ela também cobre o 404 de rota inexistente e as respostas do `GlobalDomainExceptionFilter`. A decisão de severidade, silenciamento e sampling fica em `decideCanonicalLog`.
     - **Ciclo de vida:** `app.bootstrap.completed` (`port`, `nodeEnv`), `app.bootstrap.failed` (`fatal`, com `err`, seguido de `exit(1)`), `app.shutdown.initiated` / `app.shutdown.completed` (`signal`) e `app.shutdown.failed`. A env inválida continua saindo como `app.bootstrap.env_invalid` (`fatal`) no stderr, antes de o logger existir.
   - **Schema da linha canônica HTTP** (`level` = `info` | `warn` | `error`):

     ```jsonc
     {
       "level": "info",                      // label, não número
       "time": "2026-11-28T22:55:22.975Z",   // ISO UTC
       "service": "acme-api",                // OTEL_SERVICE_NAME (stream label)
       "env": "production",                  // NODE_ENV (stream label)
       "planId": "…",                        // atributos do LogContextPort (sanitizados; nunca sobrescrevem os campos abaixo)
       "event": "http.request.completed",
       "method": "POST",
       "route": "/v1/organizations/:id",     // template; null quando nenhuma rota casou (404 de rota)
       "statusCode": 201,
       "durationMs": 7,                      // inteiro, arredondado
       "slow": false,                        // durationMs > LOG_SLOW_THRESHOLD_MS
       "correlationId": "0190…",             // RequestContext (= header x-correlation-id)
       "tenantId": null,                     // tenant ativo ao fim da requisição
       "userId": null,                       // actorId quando actorType = USER
       "errorCode": null,                    // ex.: "COMMON.RESOURCE_NOT_FOUND" (vem do filtro)
       "i18nKey": null,                      // ex.: "errors.common.resource_not_found"
       "traceId": "4bf9…4736",               // trace da requisição (T3.08b); null sem SDK
       "spanId": "00f0…02b7",                // span `request` do @fastify/otel; null sem SDK
       "err": { "type": "Error", "message": "…", "stack": "…" }, // só em 5xx
       "msg": "POST /v1/organizations/:id 201"
     }
     ```
3. **Métricas & Healthchecks (Prometheus + Grafana)**:
   - Endpoint `/metrics` para Prometheus (latência HTTP p95/p99, lag de sincronização dos Projectors MongoDB, taxa de abertura de Circuit Breakers, tamanho da fila do Outbox).
   - Endpoints `/health/live` e `/health/ready` verificando PostgreSQL, MongoDB, Redis e Kafka.
   - Em dev local, o container `grafana/otel-lgtm` entrega Collector, Loki, Tempo, Prometheus e Grafana com dashboard de APM provisionado.
   - **Implementação (T3.08c):**
     - **Biblioteca:** `@prometheus-io/client` (o `prom-client` publicado com o nome novo pela org `prometheus`; o `prom-client` está depreciado no npm). Mesma API.
     - **Registry:** `MetricsRegistry` (`src/shared/infra/observability/metrics/`, `MetricsModule` global) guarda um `Registry` próprio por app, nunca o `register` global da lib (senão os testes que sobem o app várias vezes dão "metric already registered"). Ele também liga o `collectDefaultMetrics` com o prefixo `${APP_SLUG}_`, com `-` virando `_` (ex.: `arqon_process_cpu_user_seconds_total`).
     - **`GET /metrics`:** `text/plain; version=0.0.4`, fora do OpenAPI (`@ApiExcludeController`) e sem autenticação. Em produção fica atrás da rede/ingress. O `@SkipRateLimit` entra na T3.09.
     - **Latência HTTP:** `http_server_request_duration_seconds` (histogram, buckets padrão da semconv do OTel) com os labels da semconv `http_request_method`, `http_route` e `http_response_status_code`, os mesmos que o dashboard **Application — APM overview** consulta. Sem prefixo: o nome segue a semconv `http.server.request.duration`. É gravado por um hook `onResponse` do Fastify registrado em `configureHttpApp`, no mesmo ponto e com a mesma duração da linha canônica. `http_route` é sempre o template (`/users/:id`), ou `unmatched` quando nenhuma rota casou. Método fora da lista conhecida vira `_OTHER`. `/health/*` e `/metrics` não entram no histogram.
     - **Métrica nova:** crie a métrica uma vez, num provider singleton, com `registers: [metricsRegistry.registry]`. Use o nome da semconv do OTel quando existir; senão, prefixe com `metricsRegistry.prefix`. Labels só com valores de conjunto fechado (nunca id, URL, tenant ou usuário).
     - **`GET /health/live`:** só diz que o processo responde. Não toca em dependência.
     - **`GET /health/ready`:** roda em paralelo todo `HealthIndicator` (abstract class com `name` e `check()`), cada um limitado por `HEALTH_CHECK_TIMEOUT_MS` (default `1000`). Responde `200 { status: "ok", checks: { mongodb: "up", postgres: "up", redis: "up" } }` ou `503 { status: "error", checks: { …, redis: "down" } }`, no formato de probe, fora do Problem Details ([ADR-0033](../decisions/0033-probes-de-saude-fora-do-problem-details.md)). O corpo nunca traz mensagem do driver. O motivo (`timeout` ou o `name` do erro) vai para a linha canônica do 503 (`level: error`) em `healthCheckFailures`, junto com `healthChecks`.
     - **Indicadores:** `postgres` (`SELECT 1` no `rootClient`), `mongodb` (`ping`) e `redis` (`PING`), em `src/shared/infra/http/health/indicators/`. O Nest não tem multi-provider, então o `ReadinessService` descobre no boot, via `DiscoveryService`, todo provider singleton que estende `HealthIndicator`, e falha se dois tiverem o mesmo `name`. Indicador novo (ex.: Kafka na T4.01) = uma classe que estende `HealthIndicator` nos `providers` do próprio módulo.
     - **Timeout:** os drivers não aceitam cancelamento. A promise pendente é abandonada (`runWithTimeout`), com a rejeição tardia engolida (nunca *unhandled rejection*) e o timer sempre limpo.
     - **Limite conhecido:** o `otel-lgtm` recebe só OTLP e não faz scrape do `/metrics`. Por isso o painel de latência do dashboard ainda fica vazio em dev (follow-up).

