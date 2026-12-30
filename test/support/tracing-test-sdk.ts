import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  context,
  logs,
  propagation,
  type TextMapPropagator,
  trace,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  type ReadableLogRecord,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import {
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { createInstrumentations } from "@/shared/infra/observability/tracing/instrumentations";

/**
 * In-memory tracing SDK for `test/tracing.e2e-spec.ts` only (the e2e setup
 * keeps `OTEL_SDK_DISABLED=true` everywhere else). Same instrumentations as
 * production (`createInstrumentations`), spans kept in memory, each one
 * exported as soon as it ends. Log records too (ADR-0034): with
 * `OTEL_SDK_DISABLED=false` and `OTEL_LOGS_EXPORTER=otlp` stubbed before the
 * app boots, the root logger's `OtlpLogStream` emits into this provider.
 *
 * Import it **first** in the test file: the instrumentations must be enabled
 * before `@nestjs/core`, `fastify`, `mongodb` and `ioredis` are loaded.
 */
export const spanExporter = new InMemorySpanExporter();

const provider = new TracerProvider({
  spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })],
});

export const logRecordExporter = new InMemoryLogRecordExporter();

context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
trace.setGlobalTracerProvider(provider);
logs.setGlobalLoggerProvider(
  new LoggerProvider({
    processors: [new SimpleLogRecordProcessor({ exporter: logRecordExporter })],
  })
);
registerInstrumentations({
  instrumentations: createInstrumentations(),
  tracerProvider: provider,
});

// Vitest loads packages with a native `import()`, which `require-in-the-middle`
// never sees. Most instrumentations patch files the package itself
// `require`s, but `ioredis` is patched at its main module: one CommonJS
// `require` here patches the class the app then imports (same module object).
// Production preloads with `--require`, where every load is a `require`
// (`test/scripts/instrumentation-preload.spec.ts`).
const requireFromRoot = createRequire(resolve(process.cwd(), "package.json"));
requireFromRoot("ioredis");

// `NodeSDK` registers this propagator by default (the `traceparent` of the
// envelope, T4.12a), but does not export it: taken from its own dependency.
const { W3CTraceContextPropagator } = createRequire(
  requireFromRoot.resolve("@opentelemetry/sdk-node")
)("@opentelemetry/core") as {
  W3CTraceContextPropagator: new () => TextMapPropagator;
};
propagation.setGlobalPropagator(new W3CTraceContextPropagator());

export const finishedSpans = (): ReadableSpan[] =>
  spanExporter.getFinishedSpans();

export const finishedLogRecords = (): ReadableLogRecord[] =>
  logRecordExporter.getFinishedLogRecords();
