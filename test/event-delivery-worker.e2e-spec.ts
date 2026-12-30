import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { right } from "@/shared/core/logic/either";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { EventDeliveryWorker } from "@/shared/infra/messaging/delivery/event-delivery.worker";
import { createTestApp, type TestApp } from "@/test/support/create-test-app";
import { WidgetRecorderConsumer } from "@/test/support/event-consumer-fixtures";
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
        { module: WidgetConsumersModule, providers: [WidgetRecorderConsumer] },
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

  it("starts no loop with RUN_WORKERS_IN_API=false", async () => {
    const running = await boot(false);
    expect(() => running.app.get(EventDeliveryWorker)).toThrow();

    await publish(running);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS * 6));

    expect(await pendingDeliveries(running)).toMatchObject([
      { attempts: 0, status: "PENDING" },
    ]);
    expect(running.app.get(WidgetRecorderConsumer).handled).toEqual([]);
  });
});
