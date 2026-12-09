import { createRequire } from "node:module";
import { resolve } from "node:path";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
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
 * exported as soon as it ends.
 *
 * Import it **first** in the test file: the instrumentations must be enabled
 * before `@nestjs/core`, `fastify`, `mongodb` and `ioredis` are loaded.
 */
export const spanExporter = new InMemorySpanExporter();

const provider = new TracerProvider({
  spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })],
});

context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
trace.setGlobalTracerProvider(provider);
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
createRequire(resolve(process.cwd(), "package.json"))("ioredis");

export const finishedSpans = (): ReadableSpan[] =>
  spanExporter.getFinishedSpans();
