import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import {
  type ConsumerTestModule,
  createConsumerTestModule,
  redeliver,
} from "@/test/support/create-consumer-test-module";
import { drainEventDeliveries } from "@/test/support/drain-event-deliveries";
import { widgetCreatedV1 } from "@/test/support/event-contracts/widget-events.contract";
import {
  WIDGET_LOG,
  WIDGET_LOG_CONSUMER,
  WidgetLogProjector,
} from "@/test/support/projection-fixtures";
import type { ViewDocument } from "./view-content";

describe("AppendProjector (int)", () => {
  const organizationId = UniqueEntityID.create().toString();
  const widgetId = UniqueEntityID.create().toString();
  let consumers: ConsumerTestModule;

  const log = () =>
    consumers.moduleRef
      .get(MongoReadService)
      .collection<ViewDocument & { title: string }>(WIDGET_LOG);

  const documents = () => log().find().sort({ _id: 1 }).toArray();

  const publish = (title: string) =>
    consumers.publish(widgetCreatedV1, {
      organizationId,
      title,
      version: 1,
      widgetId,
    });

  const drain = () => drainEventDeliveries(consumers.moduleRef);

  beforeAll(async () => {
    consumers = await createConsumerTestModule([WidgetLogProjector]);
  });

  afterAll(async () => {
    await consumers?.moduleRef.close();
  });

  beforeEach(async () => {
    await log().deleteMany({});
  });

  it("writes one document per event, with the eventId as `_id`", async () => {
    const first = await publish("First");
    const second = await publish("Second");

    await expect(drain()).resolves.toBe(2);

    expect(await documents()).toStrictEqual([
      { _id: first, title: "First", widgetId },
      { _id: second, title: "Second", widgetId },
    ]);
  });

  it("keeps the document as it is when the event is delivered again", async () => {
    const eventId = await publish("First");
    await drain();
    // Told apart from a rewrite: a second write would restore the title.
    await log().updateOne({ _id: eventId }, { $set: { title: "Masked" } });

    await redeliver(eventId, WIDGET_LOG_CONSUMER, widgetId);
    await expect(drain()).resolves.toBe(1);

    expect(await documents()).toStrictEqual([
      { _id: eventId, title: "Masked", widgetId },
    ]);
  });
});
