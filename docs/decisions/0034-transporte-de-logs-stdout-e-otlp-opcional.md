# ADR-0034: Transporte de logs — stdout sempre + envio OTLP opcional da linha já serializada

- **Status:** Aceito
- **Data:** 2026-12-21
- **Decisores:** José Victor
- **Tasks relacionadas:** T3.08d, F4 (workers Kafka reaproveitam o mecanismo)
- **Docs afetados:** [09-observability.md](../architecture/09-observability.md) §1–2, [`src/shared/infra/AGENTS.md`](../../src/shared/infra/AGENTS.md), `.env.example`, [T3.08d](../roadmap/tasks/T3.08d-otlp-logs-loki.md)

## Contexto

O [ADR-0006](./0006-observabilidade.md) promete a correlação Log ↔ Trace no Grafana em um clique. O [ADR-0013](./0013-estrategia-de-logging-canonical-logs-e-custo.md) §4.4 diz que só `service`, `env` e `level` viram stream labels no Loki e que `traceId`, `spanId`, `tenantId`, `userId` e `event` ficam no JSON ou em Structured Metadata.

Hoje (T3.08a/T3.08b) o Pino escreve só no stdout (`pino-pretty` em `development`), e o `NodeSDK` exporta só traces (`logRecordProcessors: []`). Em dev a API roda no host (`pnpm dev`), fora de container, então o `otel-lgtm` não tem como ler o stdout dela: **o Loki fica vazio** e os painéis "Canonical events by type", "Warnings and errors" e "Canonical logs" do dashboard `application-apm.json` não mostram nada. As queries desses painéis fazem `{service_name=~"$job"} | json | …`, ou seja, esperam que **a linha do Loki seja o JSON da linha canônica**.

Restrições que qualquer opção precisa cumprir:
1. O que chega ao Loki é **idêntico** ao stdout: o mesmo `redact`, o truncamento do `sanitizeLogAttributes`, o sampling do `decideCanonicalLog` e os mesmos campos.
2. Com o collector fora do ar, a API sobe, responde e continua escrevendo no stdout, sem travar e sem warning repetido no console.
3. Um único `NodeSDK` (o do preload da T3.08b) e um único Pino por app (`ROOT_LOGGER`). O grafo de `instrumentation.ts` não carrega `pino` (`test/scripts/instrumentation-preload.spec.ts`).
4. Nenhum atributo de recurso de alta cardinalidade: no OTLP, atributos de recurso viram labels no Loki.

### O que o `otel-lgtm` faz (verificado em 2026-12-21, imagem `0.39.0`, Loki `3.7.9`)

Configuração lida da imagem:
- O collector recebe OTLP em `:4318` e encaminha o pipeline `logs` ao endpoint OTLP nativo do Loki (`/otlp`). O Loki não tem `limits_config`/`otlp_config`, então valem os defaults (Structured Metadata ligado e o conjunto padrão de atributos de recurso promovidos a label).
- Tempo → Loki (`tracesToLogsV2`): a query é `{service_name="<service.name>"} | trace_id = "<traceId>"`. Ela filtra pelo **campo `trace_id` (Structured Metadata)**, não por texto na linha. Um `traceId` só dentro do JSON do body **não** é encontrado.
- Loki → Tempo (`derivedFields`): o link sai do campo `trace_id`.

Medido com um script que usa o `NodeSDK`, o exporter OTLP de logs e os pacotes deste repositório, com o body = linha JSON e a `trace_id`/`span_id` reconstruídas a partir da linha:
- **SDK com os defaults:** os stream labels foram `service_name` e **`service_instance_id`**. Esse é um UUID aleatório por processo, então cada restart cria um stream novo: é alta cardinalidade. Toda linha também levou `host_*`, `os_*`, `process_owner`, `process_pid` e **`process_command_args` (o argv inteiro)** como Structured Metadata, o que custa volume e arrisca vazar segredo passado na linha de comando.
- **SDK com `autoDetectResources: false` + `deployment.environment.name`:** os stream labels foram exatamente `service_name` e `deployment_environment_name`. A metadata ficou só com `trace_id`, `span_id`, `flags`, `detected_level`, `severity_*`, `scope_name` e `observed_timestamp`.
- As três queries do dashboard (`| json | event=~…`, `| json | level=~…`) funcionaram sem mudança, e a query do Tempo achou a linha pelo `trace_id`.
- **Collector fora do ar (porta fechada):** nada saiu no console durante a execução. Mas o `sdk.shutdown()` **rejeita** (`ECONNREFUSED`) e leva **~9 s** por causa dos retries do exporter. Hoje o `main.ts` faz `await shutdownTracing()` dentro do `close`, e o `registerGracefulShutdown` transforma a rejeição em `app.shutdown.failed` + exit code `1`. O problema já existe com os traces (T3.08b). Com os logs ligados ele fica garantido, porque a própria linha `app.shutdown.initiated` está na fila.
- **Dashboard:** a variável `$job`, que filtra os painéis de Loki (`service_name=~"$job"`), vem do **Prometheus** (`label_values(target_info, job)`). No `otel-lgtm` ela só tem `otelcol-contrib`, porque a API não manda métricas OTLP e ninguém faz scrape do `/metrics` (limite conhecido da T3.08c). Com o default `All` (`.+`) os painéis de log mostram a API. Ao escolher um serviço, eles ficam vazios, porque a API nunca aparece na lista.
- No `sdk-logs` 3.x, o processor é `new BatchLogRecordProcessor({ exporter, ...opções })`. Os defaults são fila de `2048`, lote de `512`, intervalo de `1000` ms e timeout de export de `30000` ms. A Logs API está no próprio `@opentelemetry/api` 1.10 (`logs`), então o `@opentelemetry/api-logs` não é necessário.

## Opções consideradas

### Opção A — Só stdout + agente coletor (Grafana Alloy, Fluent Bit ou OTel Collector `filelog`)
- ✅ É o 12-factor puro: a app não sabe para onde o log vai e não ganha nenhuma dependência.
- ✅ É o padrão em Kubernetes/ECS, onde o agente lê o stdout do container.
- ❌ Em dev a API roda no host: precisaria de `pnpm dev | tee arquivo` + mais um container com o arquivo montado, ou de um socket. É frágil, perde o `pino-pretty` e cria um caminho que não existe em produção.
- ❌ O agente precisa de configuração própria de parsing (JSON → labels/metadata) mantida no repositório, que hoje não tem nenhuma.

### Opção B — `@opentelemetry/instrumentation-pino` com envio de logs (Logs Bridge)
- ✅ É a instrumentação oficial: patcheia o `pino()` e adiciona um stream que manda cada registro ao Logs API do SDK.
- ❌ O **body** do registro vira só o `msg` e os demais campos viram atributos. As queries `| json` do dashboard param de funcionar e precisariam ser reescritas. Os nomes dos campos ficam diferentes do stdout.
- ❌ Mapeia campos e níveis do jeito dela (perde o controle de que o envio é idêntico ao stdout) e patcheia o `pino` globalmente, inclusive nos apps dos e2e.
- ❌ É mais uma instrumentação no preload, sobre a lib que o preload justamente não pode carregar.

### Opção C — stdout sempre + "tee" próprio da linha serializada para o Logs API do mesmo `NodeSDK`, ligado por env
- O `NodeSDK` da T3.08b ganha, **só quando o envio está ligado**, um `BatchLogRecordProcessor` + `OTLPLogExporter` (`http/protobuf`, `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/logs`).
- O `RootLoggerModule` escreve num `pino.multistream`: o destino atual (stdout ou `pino-pretty`) e um stream `OtlpLogStream`, que recebe **a linha já serializada** (depois de `redact`, `sanitizeLogAttributes` e sampling) e a emite pela Logs API do `@opentelemetry/api` (`logs.getLogger(...).emit`):
  - `body` = a linha JSON inteira, byte a byte igual à do stdout (as queries `| json` do dashboard continuam valendo);
  - `severityNumber`/`severityText` derivados de `level`; `timestamp` de `time`;
  - `traceId`/`spanId` da linha preenchem os campos nativos do registro OTLP, por um contexto reconstruído com `trace.setSpanContext`, já que a linha canônica sai no `onResponse`, fora do contexto do span. O Loki os guarda como Structured Metadata `trace_id`/`span_id`, que é o que o Tempo usa no "Logs for this span" (verificado);
  - nenhum atributo extra no registro: `tenantId`, `userId`, `event` etc. já estão no JSON do body (ADR-0013 §4.4).
- ✅ O envio é idêntico ao stdout **por construção**, porque parte da string serializada e não do objeto. Não tem como contornar a sanitização.
- ✅ Um SDK e um Pino, sem patch em `pino`. O stream fica em `observability/logging/` e o SDK em `observability/tracing/`, sem `pino` no grafo do preload.
- ✅ Funciona igual em dev (API no host) e em produção, e não impede um agente lendo o stdout (Opção A) no projeto derivado.
- ✅ Os workers da F4 reaproveitam o mesmo `RootLoggerModule` sem trabalho novo.
- ❌ Faz um `JSON.parse` por linha quando o envio está ligado (só para ler `level`, `time`, `traceId` e `spanId`). O custo é aceitável no volume que o ADR-0013 já limita.
- ❌ São duas dependências diretas novas (`@opentelemetry/sdk-logs` `3.1.2` e `@opentelemetry/exporter-logs-otlp-proto` `0.302.0`), que já estão no lockfile como transitivas do `sdk-node`, nas mesmas versões.

## Decisão

**Opção C**, aceita em 2026-12-21 depois da verificação no `otel-lgtm` acima. Ela é a única que mantém o envio idêntico ao stdout por construção, funciona com a API no host em dev e não exige agente nem configuração de parsing no repositório.

1. **Transporte:** o stdout é sempre a fonte (12-factor). Quando ligado, o envio OTLP sai da linha já serializada, pelo mesmo `NodeSDK`.
2. **Ligar e desligar:** pela variável padrão do OTel `OTEL_LOGS_EXPORTER`, validada no schema Zod como `otlp | none`. Defaults por `NODE_ENV`: `development` → `otlp`, `test` → `none`, `production` → `none` (em produção, o projeto derivado decide entre ligar o OTLP ou coletar o stdout com um agente, sem ingerir em dobro). `OTEL_SDK_DISABLED=true` desliga o envio junto com os traces. Desligado, nenhum processor/exporter de logs é criado e o Pino escreve direto no destino, sem `multistream`.
3. **Collector fora do ar: descarte, nunca bloqueio.** O `emit` só enfileira. O `BatchLogRecordProcessor` tem fila limitada (default `2048`) e descarta o excedente. Falha de export não é relançada nem logada no console: o `diag` do OTel só fala com `OTEL_LOG_LEVEL`. O stdout não depende do envio, porque é outro stream do `multistream`.
   - **Shutdown com prazo e sem falhar:** o `shutdownTracing()` descarrega traces e logs pendentes, mas espera no máximo um prazo curto e fixo (proposta: `2000` ms). Ele **engole** a rejeição do `sdk.shutdown()`, que só vai ao `diag`. Collector fora do ar no shutdown não vira `app.shutdown.failed` nem exit code `1`. Isso corrige também o comportamento atual dos traces (T3.08b, medido acima).
4. **Labels no Loki:**
   - O `NodeSDK` sobe com `autoDetectResources: false`. Os únicos atributos de recurso são `service.name` (= `OTEL_SERVICE_NAME`, label `service_name`) e `deployment.environment.name` (= `NODE_ENV`, label `deployment_environment_name`), os dois de baixa cardinalidade (verificado). Ficam de fora o `service.instance.id` (UUID por processo, que virava stream label) e os `host.*`/`os.*`/`process.*` (com o argv inteiro). Isso vale também para os traces: o Tempo perde esses atributos, o que aceitamos. Em produção, `k8s.*`/`cloud.*` entram pelo agente ou collector do projeto derivado (ex.: `k8sattributes`), não pelo app.
   - O `level` **não** vira stream label pelo OTLP: o Loki deriva `detected_level` da severidade e o guarda como Structured Metadata, e o `level` continua no JSON do body. Transformar a severidade em label exigiria mudar o `otlp_config` do Loki, que é do `otel-lgtm`/infra e não do app. Isto **ajusta a redação do ADR-0013 §4.4**: os labels indexados são `service_name` e `deployment_environment_name`, e o `level` é filtrável por `detected_level` e pelo JSON. A intenção do ADR-0013 (só baixa cardinalidade indexada) continua intacta.
   - `trace_id`/`span_id` vêm dos campos nativos do registro OTLP (Structured Metadata). O resto (`tenantId`, `userId`, `event`, `correlationId`) fica no JSON do body.

## Consequências

- **Positivas:** o Loki recebe logs em dev sem agente nem container extra. O dashboard provisionado funciona sem mudar as queries. O salto Tempo → Loki usa os campos nativos `trace_id`/`span_id`. A sanitização da T3.08a vale para o envio por construção.
- **Negativas / trade-offs aceitos:** um `JSON.parse` por linha com o envio ligado. Linhas descartadas no Loki se o collector cair (o stdout continua completo) e no shutdown que passar do prazo. O `level` não é stream label via OTLP. Os traces perdem os atributos `host.*`/`process.*`/`service.instance.id`. Há duas dependências `@opentelemetry/*` diretas novas.
- **Ações decorrentes (T3.08d):**
  - `OTEL_LOGS_EXPORTER` no `env.schema.ts`, no `.env.example` e em `config/load-env.spec.ts`.
  - O `createTracingSdk` passa a montar o `logRecordProcessors` conforme a env. O `RootLoggerModule` monta o `multistream` + `OtlpLogStream` só quando o envio está ligado.
  - O recurso do SDK fica com `autoDetectResources: false` + `service.name` + `deployment.environment.name`.
  - O `shutdownTracing()` ganha prazo e engole a rejeição (teste unit com SDK fake que rejeita e que nunca resolve).
  - Com `autoDetectResources: false`, o `NodeSDK` também deixa de rodar o `envDetector`, então o `OTEL_RESOURCE_ATTRIBUTES` é **ignorado** (conferido no código do `sdk-node` `0.302.0`). Documentar em `.env.example` e no 09-observability.
  - Dashboard: os painéis de Loki passam a filtrar por uma variável própria vinda do Loki (`label_values(service_name)`), sem depender do `$job` do Prometheus. As queries `| json` não mudam.
  - Atualizar [09-observability.md](../architecture/09-observability.md) §1–2 (como ver os logs e pular do trace para o log) e `src/shared/infra/AGENTS.md`.
  - Nota no ADR-0013 §4.4 apontando para este ADR (só o status/nota, sem reescrever a decisão).

## Regras para a IA

1. Log só sai do processo pelo `ROOT_LOGGER`. O envio OTLP parte **da linha já serializada** (`OtlpLogStream`), nunca do objeto do log. Proibido `@opentelemetry/instrumentation-pino` e qualquer `logger.emit` do OTel fora desse stream.
2. Um único `NodeSDK` (o do preload) e um único Pino por app: nada de um segundo `LoggerProvider` nem de um transporte Pino de rede (`pino-loki` etc.).
3. O envio nunca bloqueia nem derruba a app: processor em lote com fila limitada, falha de export silenciosa (só `diag`), o stdout sempre num stream independente e o `shutdownTracing()` com prazo, sem relançar.
4. `NodeSDK` com `autoDetectResources: false`. Atributo de recurso só com valor de baixa cardinalidade (`service.name`, `deployment.environment.name`): nunca `service.instance.id`, `host.*` ou `process.*`. Campos por requisição ficam no body JSON ou nos campos nativos `traceId`/`spanId` do registro.
5. Liga/desliga só por `OTEL_LOGS_EXPORTER` (`otlp | none`) e `OTEL_SDK_DISABLED`, validados no schema Zod. Em `test`, o default é `none`.
