import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import {
  type ConsumerTestModule,
  createConsumerTestModule,
} from "@/test/support/create-consumer-test-module";
import { drainEventDeliveries } from "@/test/support/drain-event-deliveries";
import { widgetCreatedV1 } from "@/test/support/event-contracts/widget-events.contract";
import { ownerQuery } from "@/test/support/outbox-rows";
import {
  createProjectionTables,
  PrismaWidgetActivityRepository,
  WidgetActivityRepository,
  WidgetActivitySubscriber,
} from "@/test/support/projection-fixtures";

/** The subscriber pattern of the ADR-0039 (item 6), proved by a fixture. */
describe("Subscriber without a base class (int)", () => {
  const widgetId = UniqueEntityID.create().toString();
  let consumers: ConsumerTestModule;
  let subscriber: WidgetActivitySubscriber;

  const publish = () =>
    consumers.publish(widgetCreatedV1, {
      organizationId: UniqueEntityID.create().toString(),
      title: "Widget",
      version: 1,
      widgetId,
    });

  const activities = () =>
    ownerQuery(
      `SELECT widget_id::text AS "widgetId", title FROM example_widget_activities`
    );

  const deliveries = () =>
    ownerQuery("SELECT status::text AS status, attempts FROM event_deliveries");

  const drain = () =>
    drainEventDeliveries(consumers.moduleRef, { skipBackoff: true });

  beforeAll(async () => {
    await createProjectionTables();
    consumers = await createConsumerTestModule([
      WidgetActivitySubscriber,
      {
        provide: WidgetActivityRepository,
        useClass: PrismaWidgetActivityRepository,
      },
    ]);
    subscriber = consumers.moduleRef.get(WidgetActivitySubscriber);
  });

  afterAll(async () => {
    await consumers?.moduleRef.close();
  });

  beforeEach(async () => {
    subscriber.failures.length = 0;
    await ownerQuery("DELETE FROM event_deliveries");
    await ownerQuery("DELETE FROM example_widget_activities");
  });

  it("applies the effect once, even when the first attempt returns Left", async () => {
    subscriber.failures.push("retryable");
    await publish();

    await expect(drain()).resolves.toBe(2);

    expect(await activities()).toEqual([{ title: "Widget", widgetId }]);
    expect(await deliveries()).toEqual([]);
  });

  it("goes straight to FAILED, without the effect, on NonRetryableEventError", async () => {
    subscriber.failures.push("non-retryable");
    await publish();

    await expect(drain()).resolves.toBe(1);

    expect(await activities()).toEqual([]);
    expect(await deliveries()).toEqual([{ attempts: 1, status: "FAILED" }]);
  });
});
