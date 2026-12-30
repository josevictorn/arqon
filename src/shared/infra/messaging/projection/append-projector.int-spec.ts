import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import {
  type ConsumerTestModule,
  createConsumerTestModule,
  redeliver,
} from "@/test/support/create-consumer-test-module";
import { drainEventDeliveries } from "@/test/support/drain-event-deliveries";
import {
  widgetCreatedV1,
  widgetRenamedV1,
} from "@/test/support/event-contracts/widget-events.contract";
import {
  MASKED_TITLE,
  WIDGET_LOG,
  WIDGET_LOG_CONSUMER,
  WidgetLogProjector,
} from "@/test/support/projection-fixtures";
import type { ViewDocument } from "./view-content";

/** Calls the maintenance operations without an event. */
class ExposedLogProjector extends WidgetLogProjector {
  eraseWhere(filter: Record<string, unknown>) {
    return this.erase(filter);
  }

  maskWhere(filter: Record<string, unknown>) {
    return this.mask(filter, { title: MASKED_TITLE });
  }
}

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

  describe("maintenance", () => {
    const otherWidgetId = UniqueEntityID.create().toString();

    const projector = () =>
      new ExposedLogProjector(consumers.moduleRef.get(MongoReadService));

    const seed = async () => {
      const mine = await publish("Mine");
      const other = await consumers.publish(widgetCreatedV1, {
        organizationId,
        title: "Other",
        version: 1,
        widgetId: otherWidgetId,
      });
      await drain();
      return { mine, other };
    };

    it("masks only the matching documents, also when delivered twice", async () => {
      const { mine, other } = await seed();
      const expected = [
        { _id: mine, title: MASKED_TITLE, widgetId },
        { _id: other, title: "Other", widgetId: otherWidgetId },
      ];

      const eventId = await consumers.publish(widgetRenamedV1, {
        organizationId,
        title: "Ignored",
        version: 2,
        widgetId,
      });
      await expect(drain()).resolves.toBe(1);
      expect(await documents()).toStrictEqual(expected);

      await redeliver(eventId, WIDGET_LOG_CONSUMER, widgetId);
      await expect(drain()).resolves.toBe(1);
      expect(await documents()).toStrictEqual(expected);
    });

    it("erases only the matching documents, also when run twice", async () => {
      const { other } = await seed();
      const expected = [
        { _id: other, title: "Other", widgetId: otherWidgetId },
      ];

      await projector().eraseWhere({ widgetId });
      expect(await documents()).toStrictEqual(expected);

      await projector().eraseWhere({ widgetId });
      expect(await documents()).toStrictEqual(expected);
    });

    it.each([
      { filter: {}, name: "empty" },
      { filter: { widgetId: undefined }, name: "undefined" },
    ])("refuses an $name filter and changes nothing", async ({ filter }) => {
      await seed();
      const before = await documents();

      await expect(projector().eraseWhere(filter)).rejects.toThrow(
        "maintenance filter"
      );
      await expect(projector().maskWhere(filter)).rejects.toThrow(
        "maintenance filter"
      );

      expect(before).toHaveLength(2);
      expect(await documents()).toStrictEqual(before);
    });
  });
});
