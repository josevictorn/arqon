// First, as a side-effect import (never reordered): the tracing SDK must be
// on before Nest, Fastify and the drivers are loaded.
import "@/test/support/tracing-test-sdk";
import { setTimeout as sleep } from "node:timers/promises";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { SpanKind } from "@opentelemetry/api";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";
import { LogCapture, type LogLine } from "@/test/support/log-capture";
import { finishedSpans, spanExporter } from "@/test/support/tracing-test-sdk";

const STORES_ROUTE = `/${FIXTURES_PREFIX}/tracing/stores`;
const NOT_FOUND_ROUTE = `/${FIXTURES_PREFIX}/users/missing`;

const SCOPES = {
  ioredis: "@opentelemetry/instrumentation-ioredis",
  mongodb: "@opentelemetry/instrumentation-mongodb",
  prisma: "prisma",
} as const;

const SPAN_ID = /^[0-9a-f]{16}$/u;
const WAIT_TIMEOUT_MS = 5000;
const WAIT_STEP_MS = 10;

/**
 * Polls `read` until it returns a value: the root span and the canonical
 * line (`onResponse`) may end after the client got the body.
 */
const waitFor = async <T>(
  read: () => T | undefined,
  remainingMs = WAIT_TIMEOUT_MS
): Promise<T> => {
  const value = read();
  if (value !== undefined) {
    return value;
  }
  if (remainingMs <= 0) {
    throw new Error("Timed out waiting for spans / log lines");
  }
  await sleep(WAIT_STEP_MS);
  return waitFor(read, remainingMs - WAIT_STEP_MS);
};

const isHttpRoot = (span: ReadableSpan): boolean =>
  span.kind === SpanKind.SERVER && span.parentSpanContext === undefined;

/** Whether `ancestorId` is `span` or one of its ancestors within `spans`. */
const descendsFrom = (
  span: ReadableSpan,
  ancestorId: string,
  spans: readonly ReadableSpan[]
): boolean => {
  const byId = new Map(spans.map((item) => [item.spanContext().spanId, item]));
  let current: ReadableSpan | undefined = span;
  while (current !== undefined) {
    if (current.spanContext().spanId === ancestorId) {
      return true;
    }
    const parentId: string | undefined = current.parentSpanContext?.spanId;
    current = parentId === undefined ? undefined : byId.get(parentId);
  }
  return false;
};

describe("OpenTelemetry tracing (T3.08b)", () => {
  const capture = new LogCapture();
  let app: NestFastifyApplication;
  let baseUrl = "";

  /** A real HTTP request (not `inject()`): only a socket gets the HTTP root span. */
  const request = async (path: string) => {
    const response = await fetch(`${baseUrl}${path}`);
    const body = (await response.json()) as Record<string, unknown>;
    const root = await waitFor(() => finishedSpans().find(isHttpRoot));
    const { traceId } = root.spanContext();
    const line = await waitFor<LogLine>(() => capture.canonical()[0]);
    const spans = finishedSpans().filter(
      (span) => span.spanContext().traceId === traceId
    );
    return { body, line, response, root, spans, traceId };
  };

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    vi.stubEnv("LOG_READ_SAMPLE_RATE", "1");
    app = await createHttpTestApp([HttpFixturesModule], {
      logDestination: capture.stream,
    });
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    capture.clear();
    spanExporter.reset();
  });

  it("traces one request as HTTP root → Prisma, MongoDB and ioredis spans of the same trace", async () => {
    const { response, root, spans, traceId } = await request(STORES_ROUTE);

    expect(response.status).toBe(200);
    expect(root.name).toBe(`GET ${STORES_ROUTE}`);
    for (const scope of Object.values(SCOPES)) {
      const children = spans.filter(
        (span) => span.instrumentationScope.name === scope
      );
      expect(children, scope).not.toHaveLength(0);
      for (const child of children) {
        expect(child.spanContext().traceId).toBe(traceId);
        expect(
          descendsFrom(child, root.spanContext().spanId, spans),
          `${scope}: ${child.name}`
        ).toBe(true);
      }
    }
  });

  it("puts the trace ids on the canonical log line, pointing at a span that covers the request", async () => {
    const { line, spans, traceId } = await request(STORES_ROUTE);
    const prismaSpan = spans.find(
      (span) => span.instrumentationScope.name === SCOPES.prisma
    );

    expect(line).toMatchObject({ statusCode: 200, traceId });
    expect(line.spanId).toEqual(expect.stringMatching(SPAN_ID));
    expect(prismaSpan).toBeDefined();
    expect(
      descendsFrom(prismaSpan as ReadableSpan, line.spanId as string, spans)
    ).toBe(true);
  });

  it("returns the trace id in the Problem Details of an error and on its canonical line", async () => {
    const { body, line, response, traceId } = await request(NOT_FOUND_ROUTE);

    expect(response.status).toBe(404);
    expect(body).toMatchObject({ code: "COMMON.RESOURCE_NOT_FOUND", traceId });
    expect(line).toMatchObject({ statusCode: 404, traceId });
  });
});
