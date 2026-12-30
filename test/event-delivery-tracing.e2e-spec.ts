// First, as a side-effect import (never reordered): the tracing SDK must be
// on before Nest, Fastify and the drivers are loaded.
import "@/test/support/tracing-test-sdk";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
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
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { left, right } from "@/shared/core/logic/either";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { createTestApp, type TestApp } from "@/test/support/create-test-app";
import { drainEventDeliveries } from "@/test/support/drain-event-deliveries";
import { ScriptedWidgetConsumer } from "@/test/support/event-consumer-fixtures";
import { widgetCreatedV1 } from "@/test/support/event-contracts/widget-events.contract";
import { LogCapture } from "@/test/support/log-capture";
import { finishedSpans, spanExporter } from "@/test/support/tracing-test-sdk";

const CONSUMER = "example.widget-scripted";

class WidgetConsumersModule {}

const isConsumerSpan = ({ kind }: ReadableSpan) => kind === SpanKind.CONSUMER;

/** Whether `ancestorId` is an ancestor of `span` within `spans`. */
const descendsFrom = (
  span: ReadableSpan,
  ancestorId: string,
  spans: readonly ReadableSpan[]
): boolean => {
  const parentId = span.parentSpanContext?.spanId;
  if (parentId === undefined || parentId === ancestorId) {
    return parentId === ancestorId;
  }
  const parent = spans.find((item) => item.spanContext().spanId === parentId);
  return parent !== undefined && descendsFrom(parent, ancestorId, spans);
};

describe("CONSUMER span of an event delivery (T4.12a)", () => {
  const capture = new LogCapture();
  let testApp: TestApp;
  let consumer: ScriptedWidgetConsumer;

  /** Writes one event inside a span, as a request does; returns that span. */
  const publish = () =>
    trace.getTracer("test").startActiveSpan("request", async (span) => {
      const uow = testApp.app.get(UnitOfWork);
      await testApp.app.get(AlsRequestContext).runAsSystem(() =>
        uow.execute(() => {
          uow.addIntegrationEvent(widgetCreatedV1, {
            aggregateId: UniqueEntityID.create().toString(),
            aggregateVersion: 1,
            payload: {
              organizationId: UniqueEntityID.create().toString(),
              title: "Widget",
            },
          });
          return Promise.resolve(right(undefined));
        })
      );
      span.end();
      return span.spanContext();
    });

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    testApp = await createTestApp({
      imports: [
        { module: WidgetConsumersModule, providers: [ScriptedWidgetConsumer] },
      ],
      logDestination: capture.stream,
    });
    consumer = testApp.app.get(ScriptedWidgetConsumer);
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await testApp?.close();
  });

  beforeEach(() => {
    capture.clear();
    spanExporter.reset();
  });

  it("continues the trace of the envelope and is the parent of what the handler does", async () => {
    let handlerSpanId: string | undefined;
    consumer.script = async () => {
      const { client } = testApp.app.get(PrismaService);
      await trace
        .getTracer("test")
        .startActiveSpan("handler query", async (inner) => {
          handlerSpanId = inner.spanContext().spanId;
          await client.$queryRaw`SELECT 1`;
          inner.end();
        });
      return right(undefined);
    };
    const request = await publish();
    const { payload } = await testApp.app
      .get(PrismaService)
      .rootClient.outboxEvent.findFirstOrThrow();
    const { traceparent } = payload as { traceparent: string };

    await drainEventDeliveries(testApp.app);

    const spans = finishedSpans();
    const [span, ...others] = spans.filter(isConsumerSpan);
    expect(others).toEqual([]);
    expect(span?.name).toBe(`${widgetCreatedV1.eventName} process`);
    expect(span?.spanContext().traceId).toBe(request.traceId);
    expect(traceparent).toContain(request.traceId);
    expect(traceparent.split("-")[2]).toBe(span?.parentSpanContext?.spanId);
    expect(span?.status.code).toBe(SpanStatusCode.UNSET);
    const line = capture.lines.find(
      ({ event }) => event === "event.delivery.completed"
    );
    expect(span?.attributes).toEqual({
      "messaging.consumer.group.name": CONSUMER,
      "messaging.destination.name": widgetCreatedV1.eventName,
      "messaging.message.id": line?.eventId,
      "messaging.operation.type": "process",
      "messaging.system": "postgresql",
    });
    const spanId = span?.spanContext().spanId ?? "";
    expect(line).toMatchObject({ spanId, traceId: request.traceId });
    const query = spans.find(
      (item) =>
        item.instrumentationScope.name === "prisma" &&
        item.parentSpanContext?.spanId === handlerSpanId
    );
    expect(query).toBeDefined();
    expect(descendsFrom(query as ReadableSpan, spanId, spans)).toBe(true);
  });

  it("has error status, without the message of the error, when the handler fails", async () => {
    consumer.script = () =>
      Promise.resolve(left(new Error("ana@example.com is a duplicate")));
    await publish();

    await drainEventDeliveries(testApp.app);

    expect(finishedSpans().filter(isConsumerSpan)).toMatchObject([
      { status: { code: SpanStatusCode.ERROR, message: "Error" } },
    ]);
  });
});
