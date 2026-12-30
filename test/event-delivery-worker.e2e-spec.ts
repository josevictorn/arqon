import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NonRetryableEventError } from "@/shared/application/messaging/non-retryable-event.error";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { left, right } from "@/shared/core/logic/either";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { EVENT_DELIVERY_DURATION } from "@/shared/infra/messaging/delivery/event-delivery.metrics";
import { EventDeliveryWorker } from "@/shared/infra/messaging/delivery/event-delivery.worker";
import { EVENT_QUEUE_METRIC_NAMES } from "@/shared/infra/messaging/delivery/event-queue.metrics";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import { createTestApp, type TestApp } from "@/test/support/create-test-app";
import {
  ScriptedWidgetConsumer,
  WidgetRecorderConsumer,
} from "@/test/support/event-consumer-fixtures";
import { widgetCreatedV1 } from "@/test/support/event-contracts/widget-events.contract";

const POLL_INTERVAL_MS = 50;

class WidgetConsumersModule {}

/** Writes one event as a Command does; returns its aggregate. */
const publish = async ({ app }: TestApp): Promise<string> => {
  const uow = app.get(UnitOfWork);
  const aggregateId = UniqueEntityID.create().toString();
  await app.get(AlsRequestContext).runAsSystem(() =>
    uow.execute(() => {
      uow.addIntegrationEvent(widgetCreatedV1, {
        aggregateId,
        aggregateVersion: 1,
        payload: {
          organizationId: UniqueEntityID.create().toString(),
          title: "Widget",
        },
      });
      return Promise.resolve(right(undefined));
    })
  );
  return aggregateId;
};

describe("EventDeliveryWorker in the API process (T4.11b)", () => {
  let testApp: TestApp | undefined;

  const boot = async (runWorkers: boolean): Promise<TestApp> => {
    vi.stubEnv("RUN_WORKERS_IN_API", String(runWorkers));
    testApp = await createTestApp({
      imports: [
        {
          module: WidgetConsumersModule,
          providers: [WidgetRecorderConsumer, ScriptedWidgetConsumer],
        },
      ],
    });
    return testApp;
  };

  const pendingDeliveries = ({ app }: TestApp) =>
    app.get(PrismaService).rootClient.eventDelivery.findMany();

  beforeEach(() => {
    vi.stubEnv("EVENT_WORKER_POLL_INTERVAL_MS", String(POLL_INTERVAL_MS));
  });

  afterEach(async () => {
    // The tests share the schema of the file.
    const { rootClient } = testApp?.app.get(PrismaService) ?? {};
    await rootClient?.eventDelivery.deleteMany();
    await rootClient?.outboxEvent.deleteMany();
    await testApp?.close();
    testApp = undefined;
    vi.unstubAllEnvs();
  });

  it("processes a delivery on its own with RUN_WORKERS_IN_API=true", async () => {
    const running = await boot(true);
    const { handled } = running.app.get(WidgetRecorderConsumer);

    const aggregateId = await publish(running);

    await vi.waitFor(
      async () => expect(await pendingDeliveries(running)).toEqual([]),
      { timeout: 4000 }
    );
    expect(handled).toMatchObject([
      { delivery: { attempt: 1, orderingKey: aggregateId } },
    ]);
  });

  it("exposes the state of the queue and the duration of the executions on /metrics (T4.12a)", async () => {
    const running = await boot(true);
    const { rootClient } = running.app.get(PrismaService);
    const { prefix } = running.app.get(MetricsRegistry);
    // Fails for good; the recorder consumes the same event with success.
    running.app.get(ScriptedWidgetConsumer).script = () =>
      Promise.resolve(left(new NonRetryableEventError("no")));
    await publish(running);
    await vi.waitFor(
      async () =>
        expect(await pendingDeliveries(running)).toMatchObject([
          { consumer: "example.widget-scripted", status: "FAILED" },
        ]),
      { timeout: 4000 }
    );
    // Not due for an hour, so the worker leaves them alone.
    const eventId = UniqueEntityID.create().toString();
    const occurredAt = new Date(Date.now() - 120_000);
    await rootClient.outboxEvent.create({
      data: {
        ...(await rootClient.outboxEvent.findFirstOrThrow()),
        id: eventId,
        occurredAt,
        payload: {},
      },
    });
    await rootClient.eventDelivery.createMany({
      data: ["example.widget-recorder", "example.gone"].map((consumer) => ({
        consumer,
        eventId,
        id: UniqueEntityID.create().toString(),
        nextAttemptAt: new Date(Date.now() + 3_600_000),
        orderingKey: "waiting",
      })),
    });

    const { body } = await running.inject({ method: "GET", url: "/metrics" });

    const gauge = (name: string, consumer: string): number | undefined => {
      const line = body
        .split("\n")
        .find((text) =>
          text.startsWith(`${prefix}${name}{consumer="${consumer}"} `)
        );
      return line === undefined ? undefined : Number(line.split(" ").at(-1));
    };
    const { failed, oldestPendingAge, pending } = EVENT_QUEUE_METRIC_NAMES;
    expect(gauge(pending, "example.widget-recorder")).toBe(1);
    expect(gauge(failed, "example.widget-recorder")).toBe(0);
    expect(gauge(pending, "example.widget-scripted")).toBe(0);
    expect(gauge(failed, "example.widget-scripted")).toBe(1);
    expect(gauge(oldestPendingAge, "example.widget-scripted")).toBe(0);
    const age = gauge(oldestPendingAge, "example.widget-recorder");
    expect(age).toBeGreaterThan(110);
    expect(age).toBeLessThan(180);
    // Its consumer is not in the code: never a series with its name.
    expect(gauge(pending, "unknown")).toBe(1);
    expect(body).not.toContain("example.gone");
    expect(body).toContain(
      `${prefix}${EVENT_DELIVERY_DURATION}_count{consumer="example.widget-recorder",outcome="completed"} 1`
    );
    expect(body).toContain(
      `${prefix}${EVENT_DELIVERY_DURATION}_count{consumer="example.widget-scripted",outcome="dead"} 1`
    );
  });

  it("starts no loop with RUN_WORKERS_IN_API=false", async () => {
    const running = await boot(false);
    expect(() => running.app.get(EventDeliveryWorker)).toThrow();

    await publish(running);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 6));

    expect(await pendingDeliveries(running)).toMatchObject([
      { attempts: 0, status: "PENDING" },
      { attempts: 0, status: "PENDING" },
    ]);
    expect(running.app.get(WidgetRecorderConsumer).handled).toEqual([]);
  });

  it("exposes no metrics of the queue with RUN_WORKERS_IN_API=false (T4.12a)", async () => {
    const running = await boot(false);

    const { body } = await running.inject({ method: "GET", url: "/metrics" });

    expect(body).toContain("process_cpu_user_seconds_total");
    expect(body).not.toContain("event_deliver");
  });
});
