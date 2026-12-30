> Extraído do blueprint original. Decisões que alteram este conteúdo vivem em [docs/decisions](../decisions/README.md) — **um ADR aceito prevalece sobre este texto**.

# 10. Observabilidade Full-Stack (OpenTelemetry + `nestjs-pino` + Prometheus + Grafana LGTM)

1. **Distributed Tracing (OpenTelemetry SDK — ver [ADR-0006](../decisions/0006-observabilidade.md))**:
   - O SDK do OpenTelemetry inicializa antes do NestJS (`instrumentation.ts`), instrumentando automaticamente **Fastify**, **NestJS Core (Controllers/Guards/Interceptors/Pipes)**, **Prisma (PostgreSQL)**, **MongoDB Driver** e **Redis (ioredis)**.
   - Quando um Command grava um evento no `Outbox`, o `traceparent` atual vai no envelope. O worker de entregas abre um span `CONSUMER` (`<eventName> process`) filho desse `traceparent`, então o trace segue do request até o **Projector** e a view no **MongoDB** na mesma linha do tempo do Grafana Tempo ([ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md)). O span envolve a transação inteira da entrega, tem status de erro em qualquer desfecho que não seja sucesso e traz `messaging.system` (`postgresql`), `messaging.operation.type` (`process`), `messaging.destination.name` (evento), `messaging.consumer.group.name` (consumidor) e `messaging.message.id` (`eventId`).
   - **Implementação (T3.08b):**
     - **Carregamento:** `src/instrumentation.ts` sobe o `NodeSDK` antes do `main`, por preload: `pnpm start` = `node --require ./dist/instrumentation.js dist/main.js`; `pnpm dev` = `nest start --watch --exec "node --require ./dist/instrumentation.js"`. As instrumentações patcheiam `@nestjs/core`, `fastify`, `mongodb` e `ioredis` no primeiro `require`: um import desses antes do SDK desliga os spans em silêncio. O `test/scripts/instrumentation-preload.spec.ts` garante que o preload não carrega nenhum deles e que, depois dele, `ioredis` e o `NestFactory` saem patcheados.
     - **Env:** o preload valida o env com o mesmo `loadEnv()` do `main` (`.env` + schema Zod), já que roda antes do `EnvModule`. `OTEL_SDK_DISABLED=true` desliga tudo (é o default nos testes); env inválida não sobe SDK (o `main` reporta). `service.name` = `OTEL_SERVICE_NAME` (default `${APP_SLUG}-api`, ou `${APP_SLUG}-worker` com `PROCESS_ROLE=worker`, definida pelos scripts do worker). Export OTLP `http/protobuf` em lote para `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces`; headers (`OTEL_EXPORTER_OTLP_HEADERS`), sampler e limites seguem as variáveis `OTEL_*` padrão, lidas pelo próprio SDK. Traces e, com `OTEL_LOGS_EXPORTER=otlp`, logs (T3.08d, §2). Métricas ficam com o `/metrics` da T3.08c.
     - **Recurso ([ADR-0034](../decisions/0034-transporte-de-logs-stdout-e-otlp-opcional.md)):** só `service.name` e `deployment.environment.name` (= `NODE_ENV`), com `autoDetectResources: false`. Os detectors padrão punham um `service.instance.id` aleatório por processo (um stream novo no Loki a cada restart) e `host.*`/`os.*`/`process.*` (com o argv inteiro) em cada registro. Sem detectors, o `OTEL_RESOURCE_ATTRIBUTES` também é ignorado.
     - **Instrumentações** (`src/shared/infra/observability/tracing/instrumentations.ts`, lista única de produção e e2e): `http` (span raiz `SERVER`), `@fastify/otel` (span `request` e do handler, e o template da rota no nome do raiz; sem span por hook do Fastify), `nestjs-core` (controller/handler), `@prisma/instrumentation`, `mongodb` e `ioredis` (sem valores de query; argumentos do Redis mascarados).
     - **Shutdown:** o `main.ts` fecha o app e depois chama `shutdownTracing()`, que descarrega spans e registros de log pendentes antes de `app.shutdown.completed`. Ele espera no máximo `TELEMETRY_SHUTDOWN_TIMEOUT_MS` (2 s) e nunca rejeita: com o collector fora do ar, os exporters tentariam por ~9 s e a rejeição virava `app.shutdown.failed` + exit code `1`. A falha vai só ao `diag` do OTel (visível com `OTEL_LOG_LEVEL`).
     - **Logs ↔ traces:** um `mixin` do Pino põe `traceId` e `spanId` do span ativo em toda linha emitida dentro de um span. A linha canônica HTTP usa os ids capturados no `onRequest` (span `request` do `@fastify/otel`, filho do raiz), porque o `onResponse` roda fora do contexto async da requisição. O `traceId` do Problem Details é o do span ativo no filtro.
   - **Como ver um trace em dev:** `pnpm infra:up:full` (ou só o profile `observability`), `pnpm dev`, faça uma requisição e copie o `traceId` da resposta de erro ou da linha de log. No Grafana (`http://localhost:${GRAFANA_PORT}`, default `3001`, `admin`/`admin`), abra **Explore → Tempo** e busque pelo trace ID, ou use o painel "Recent traces" do dashboard **Application — APM overview**. Sem o `otel-lgtm` de pé, a API sobe normal e os spans se perdem sem erro; use `OTEL_SDK_DISABLED=true` para nem instrumentar.
   - **Como ver os logs e pular do trace para o log (T3.08d):** com o mesmo setup (`OTEL_LOGS_EXPORTER` fica `otlp` por default em `development`), os painéis "Canonical events by type", "Warnings and errors" e "Canonical logs" do dashboard **Application — APM overview** mostram as linhas. Eles filtram pela variável `log service` (`service_name` do Loki), separada da `service` (`job`), que vem do Prometheus e ainda não lista a API. No **Explore → Loki**, use `{service_name="<OTEL_SERVICE_NAME>"} | json`. Do trace no Tempo, o botão **Logs for this span** roda `{service_name="…"} | trace_id = "<traceId>"` e abre a linha canônica. Da linha no Loki, o campo `trace_id` leva de volta ao trace.
2. **Logs Estruturados e Estratégia de Custo (`nestjs-pino` — ver [ADR-0013](../decisions/0013-estrategia-de-logging-canonical-logs-e-custo.md))**:
   - **Canonical Log Lines (Wide Events):** em vez de espalhar múltiplos `logger.info` por Controller, Use Case e Repository, cada unidade de trabalho emite **1 única linha canônica rica** no encerramento da fronteira, enriquecida durante a execução via `LogContextPort` (`AsyncLocalStorage`).
   - **Os 4 pontos estratégicos de emissão (`info`/`warn`/`error`):**
     1. **Fronteira HTTP (`CanonicalHttpLogInterceptor` + `GlobalDomainExceptionFilter`):** 1 log `event: "http.request.completed"` por requisição (com `method`, `route`, `statusCode`, `durationMs`, `tenantId`, `userId`, `errorCode`, `slow`). Auto-log bruto de entrada/saída do Fastify fica desativado.
     2. **Fronteira de entrega de eventos (worker, [ADR-0039](../decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md)):** 1 log por tentativa de entrega: `event.delivery.completed` (`info`), `event.delivery.failed` (`warn`, nova tentativa agendada), `event.delivery.dead` (`error`, a entrega virou `FAILED`) ou `event.delivery.lease_lost` (`warn`, outro worker assumiu a entrega). Projectors e subscribers não logam: enriquecem essa linha com `LogContextPort.set()`.
     3. **Fronteira de Resiliência (`ResilienceRegistry`):** loga apenas transições de Circuit Breaker (`resilience.circuit_breaker.opened | half_open | closed`), retries agendados (`resilience.retry.scheduled`) e timeouts (`resilience.timeout`).
     4. **Ciclo de Vida (`main.ts` / `main.worker.ts`):** startup, graceful shutdown e erros fatais de boot.
   - **Regras por camada:**
     - `domain/`: zero Logger.
     - `application/` (Use Cases): permitido apenas `LoggerPort.debug()` (desligado em prod onde `LOG_LEVEL=info`) e `LogContextPort.set({ ... })` para anexar atributos de negócio à linha canônica da requisição/evento.
     - `infra/` (Repositories/Adapters): proibido *log-and-rethrow* (a fronteira loga uma única vez).
   - **Severidade semântica estrita:**
     - `4xx` de negócio (`Either` `Left`) **não é `error`** e não serializa stack trace: sai no Canonical Log como `info` (ou `warn` em `401`/`403`/`429`).
     - `error` é exclusivo para `5xx`, exceções não tratadas, entrega de evento que virou `FAILED`, **Circuit Breaker aberto** ou queda de infra.
   - **Controle de volume e custo em produção:**
     - **Silenciamento de rotas de infra:** `/health/live`, `/health/ready` e `/metrics` não geram log quando `statusCode < 400`.
     - **Tail-based Sampling de leituras:** Commands (mutações), erros (`>= 400`), `warn`/`error` e requisições lentas (`durationMs > LOG_SLOW_THRESHOLD_MS`, default `500ms`) têm **100% de retenção**; Queries `GET`/`HEAD` rápidas `2xx` respeitam `LOG_READ_SAMPLE_RATE` (`1.0` em dev, ex.: `0.1` em prod).
     - **Higiene e Redact:** todo log inclui `{ traceId, spanId, tenantId, userId, event }`; nunca loga `req.body`/`res.body` brutos; strings em metadados são truncadas em 512 chars; dados sensíveis (`password`, `token`, `authorization`, `creditCard`, `secret`) passam por `redact` no Pino.
     - **Baixa cardinalidade no Loki:** só valores de conjunto pequeno viram stream labels. Via OTLP ([ADR-0034](../decisions/0034-transporte-de-logs-stdout-e-otlp-opcional.md)), os labels são `service_name` e `deployment_environment_name`. O `level` vira `detected_level` (Structured Metadata) e continua no JSON, e `trace_id`/`span_id` são Structured Metadata. `traceId`, `tenantId`, `userId` e `event` ficam no JSON da linha.
   - **Implementação (T3.08a):**
     - **Portas:** `LoggerPort` (só `debug`) e `LogContextPort` (`set`) em `src/shared/application/logging/` ([ADR-0032](../decisions/0032-portas-de-logging-em-shared-application.md)). As implementações são `PinoLoggerAdapter` e `AlsLogContext` (atributos no store do `RequestContext`), em `src/shared/infra/observability/logging/`.
     - **Logger:** um Pino por app (`ROOT_LOGGER`), escrevendo em stdout (`pino-pretty` em `development`), com `level` = `LOG_LEVEL`, `base: { service: OTEL_SERVICE_NAME, env: NODE_ENV }` e `redact` de `password`, `token`, `authorization`, `cookie`, `creditCard` e `secret` (na raiz, em `*.x` e em `*.*.x`, com o valor `[REDACTED]`). O `nestjs-pino` usa esse mesmo logger com `autoLogging: false` e `quietReqLogger`. O `log` do próprio Nest (rotas mapeadas, "application started") sai como `debug`.
     - **Linha HTTP:** é emitida pelo hook `onResponse` do Fastify, registrado em `configureHttpApp`. Por ser hook do Fastify, ela também cobre o 404 de rota inexistente e as respostas do `GlobalDomainExceptionFilter`. A decisão de severidade, silenciamento e sampling fica em `decideCanonicalLog`.
     - **Envio ao Loki via OTLP (T3.08d · [ADR-0034](../decisions/0034-transporte-de-logs-stdout-e-otlp-opcional.md)):** o stdout continua sendo a saída padrão. Com `OTEL_LOGS_EXPORTER=otlp` (default em `development`; `none` em `test` e `production`) e o SDK ligado, o `ROOT_LOGGER` escreve num `pino.multistream`: o destino de sempre e o `OtlpLogStream` (`observability/logging/otlp-log-stream.ts`). O stream recebe **a linha já serializada**, depois do `redact`, do truncamento e do sampling, e a emite pela Logs API do `@opentelemetry/api` com o body igual byte a byte ao stdout. Da linha ele só lê `level` (severidade), `time` (timestamp) e `traceId`/`spanId` (campos nativos do registro OTLP, porque a linha canônica sai fora do contexto do span). O `NodeSDK` do preload exporta em lote (`BatchLogRecordProcessor`, fila de 2048, o excedente é descartado) para `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/logs`. Com o collector fora do ar, a API responde, o stdout fica completo e nada aparece no console. Fora do escopo: os logs do `app.bootstrap.failed` (logger avulso, só stdout) e os emitidos depois do `shutdownTracing()` (`app.shutdown.completed`) não chegam ao Loki.
     - **Ciclo de vida:** `app.bootstrap.completed` (`port`, `nodeEnv`), `app.bootstrap.failed` (`fatal`, com `err`, seguido de `exit(1)`), `app.shutdown.initiated` / `app.shutdown.completed` (`signal`) e `app.shutdown.failed`. Depois de `app.shutdown.completed`, o `registerGracefulShutdown` espera o logger esvaziar (`flushLogger`, no máximo 1 s) e só então reemite o sinal: o `pino-pretty` roda num worker, e um processo encerrado por sinal não o deixa escrever as últimas linhas (T3.08d). A env inválida continua saindo como `app.bootstrap.env_invalid` (`fatal`) no stderr, antes de o logger existir.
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
   - **Schema da linha canônica de entrega (T4.12a)** (`canonical-delivery-log.ts`, emitida pelo `EventDeliveryExecutor`):

     ```jsonc
     {
       "level": "warn",
       "widgetId": "…",                      // atributos do LogContextPort (nunca sobrescrevem os campos abaixo)
       "event": "event.delivery.failed",     // completed | failed | dead | lease_lost
       "consumer": "billing.example",        // nome persistido do consumidor
       "eventName": "example.widget.created.v1",
       "eventId": "0190…",
       "deliveryId": "0190…",
       "schemaVersion": 1,                   // null se o envelope não foi validado (idem correlationId e tenantId)
       "attempt": 2,
       "durationMs": 12,
       "correlationId": "0190…",
       "tenantId": "0190…",
       "traceId": "4bf9…4736",               // o do traceparent do envelope; null sem SDK
       "spanId": "00f0…02b7",                // span CONSUMER; null sem SDK
       "error": "PrismaClientKnownRequestError [P2002]", // só nomes e códigos, como em last_error; ausente em completed
       "nextAttemptAt": "2026-12-30T12:00:04.000Z",      // só em failed; null se a falha não pôde ser gravada
       "reason": "max_attempts",             // só em dead: max_attempts | invalid_envelope | no_handler | non_retryable
       "err": { "type": "Error", "message": "…", "stack": "…" } // só em dead
     }
     ```

     A mensagem do erro só sai em `dead`: em `failed` ela se repetiria a cada tentativa e pode ter dado pessoal. Se o PostgreSQL cai antes de a falha ser gravada, a linha sai com `nextAttemptAt: null` (a entrega volta quando o *lease* expira), junto do `event.worker.failed`.
   - **Limpeza do Outbox (T4.12b):** `outbox.cleanup.completed` (`info`, com `deleted` e `durationMs`), só quando apagou algo, e `outbox.cleanup.failed` (`error`); o próximo ciclo tenta de novo.
3. **Métricas & Healthchecks (Prometheus + Grafana)**:
   - Endpoint `/metrics` para Prometheus (latência HTTP p95/p99, taxa de abertura de Circuit Breakers e fila de entregas).
   - **Fila de entregas (T4.12a)**, com o prefixo `${APP_SLUG}_` e só nos processos com o `WorkersModule`:
     - `event_delivery_duration_seconds` (histograma, `consumer` e `outcome`): duração de cada execução.
     - `event_deliveries_pending`, `event_delivery_oldest_pending_age_seconds` (o atraso dos Projectors, contado do `occurred_at` do evento) e `event_deliveries_failed` (gauges, `consumer`): lidos no *scrape* com uma consulta agregada, limite de 2 s e cache de 5 s. Se a consulta falha, ficam os últimos valores e sai um `warn` `event.queue_metrics.failed`.
     - A tabela é uma só: todo worker expõe os mesmos gauges. Agregue com `max by (consumer)`, nunca `sum`.
     - `consumer="unknown"` soma as entregas de consumidores que não existem mais no código. Ninguém as processa: valor acima de zero pede ação (ou é um deploy em andamento).
   - Endpoints `/health/live` e `/health/ready` verificando PostgreSQL, MongoDB e Redis.
   - Em dev local, o container `grafana/otel-lgtm` entrega Collector, Loki, Tempo, Prometheus e Grafana com dashboard de APM provisionado.
   - **Implementação (T3.08c):**
     - **Biblioteca:** `@prometheus-io/client` (o `prom-client` publicado com o nome novo pela org `prometheus`; o `prom-client` está depreciado no npm). Mesma API.
     - **Registry:** `MetricsRegistry` (`src/shared/infra/observability/metrics/`, `MetricsModule` global) guarda um `Registry` próprio por app, nunca o `register` global da lib (senão os testes que sobem o app várias vezes dão "metric already registered"). Ele também liga o `collectDefaultMetrics` com o prefixo `${APP_SLUG}_`, com `-` virando `_` (ex.: `arqon_process_cpu_user_seconds_total`).
     - **`GET /metrics`:** `text/plain; version=0.0.4`, fora do OpenAPI (`@ApiExcludeController`) e sem autenticação. Em produção fica atrás da rede/ingress. O `@SkipRateLimit` entra na T3.09.
     - **Latência HTTP:** `http_server_request_duration_seconds` (histogram, buckets padrão da semconv do OTel) com os labels da semconv `http_request_method`, `http_route` e `http_response_status_code`, os mesmos que o dashboard **Application — APM overview** consulta. Sem prefixo: o nome segue a semconv `http.server.request.duration`. É gravado por um hook `onResponse` do Fastify registrado em `configureHttpApp`, no mesmo ponto e com a mesma duração da linha canônica. `http_route` é sempre o template (`/users/:id`), ou `unmatched` quando nenhuma rota casou. Método fora da lista conhecida vira `_OTHER`. `/health/*` e `/metrics` não entram no histogram.
     - **Métrica nova:** crie a métrica uma vez, num provider singleton, com `registers: [metricsRegistry.registry]`. Use o nome da semconv do OTel quando existir; senão, prefixe com `metricsRegistry.prefix`. Labels só com valores de conjunto fechado (nunca id, URL, tenant ou usuário).
     - **`GET /health/live`:** só diz que o processo responde. Não toca em dependência.
     - **`GET /health/ready`:** roda em paralelo todo `HealthIndicator` (abstract class com `name` e `check()`), cada um limitado por `HEALTH_CHECK_TIMEOUT_MS` (default `1000`). Responde `200 { status: "ok", checks: { mongodb: "up", postgres: "up", redis: "up" } }` ou `503 { status: "error", checks: { …, redis: "down" } }`, no formato de probe, fora do Problem Details ([ADR-0033](../decisions/0033-probes-de-saude-fora-do-problem-details.md)). O corpo nunca traz mensagem do driver. O motivo (`timeout` ou o `name` do erro) vai para a linha canônica do 503 (`level: error`) em `healthCheckFailures`, junto com `healthChecks`.
     - **Indicadores:** `postgres` (`SELECT 1` no `rootClient`), `mongodb` (`ping`) e `redis` (`PING`), em `src/shared/infra/http/health/indicators/`. O Nest não tem multi-provider, então o `ReadinessService` descobre no boot, via `DiscoveryService`, todo provider singleton que estende `HealthIndicator`, e falha se dois tiverem o mesmo `name`. Indicador novo = uma classe que estende `HealthIndicator` nos `providers` do próprio módulo.
     - **Timeout:** os drivers não aceitam cancelamento. A promise pendente é abandonada (`runWithTimeout`), com a rejeição tardia engolida (nunca *unhandled rejection*) e o timer sempre limpo.
     - **Worker (T4.03a):** o `main.worker.ts` expõe em `WORKER_PORT` (default `3100`) só `/health/live`, `/health/ready` (os mesmos indicadores) e `/metrics`, pelo mesmo Fastify da API (`configureHttpPlatform`). Sem CORS, `/docs`, rate limit nem rotas de módulo: o resto responde `404` em Problem Details. São dois alvos de scrape em produção, a API e o worker. As métricas têm os mesmos nomes nos dois, e quem os separa é o `job`/`instance` do scrape. Os logs de ciclo de vida também são os mesmos `app.*`, distinguidos pelo campo `service`. Com `RUN_WORKERS_IN_API=true` (desenvolvimento), o trabalho do worker roda dentro da API e aparece no `/metrics` dela.
     - **Limite conhecido:** o `otel-lgtm` recebe só OTLP e não faz scrape do `/metrics`. Por isso o painel de latência do dashboard ainda fica vazio em dev (follow-up).

