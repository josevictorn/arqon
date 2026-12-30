import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
} from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import {
  type ConsumerTestModule,
  createConsumerTestModule,
  redeliver,
  withdrawDelivery,
} from "@/test/support/create-consumer-test-module";
import { drainEventDeliveries } from "@/test/support/drain-event-deliveries";
import {
  widgetCreatedV1,
  widgetRenamedV1,
} from "@/test/support/event-contracts/widget-events.contract";
import { ownerQuery } from "@/test/support/outbox-rows";
import {
  createProjectionTables,
  WIDGET_VIEW,
  WIDGET_VIEW_CONSUMER,
  WidgetViewProjector,
} from "@/test/support/projection-fixtures";
import type { ViewContent, ViewDocument } from "./view-content";

describe("StateProjector (int)", () => {
  const organizationId = UniqueEntityID.create().toString();
  let consumers: ConsumerTestModule;
  let widgetId: string;

  const documents = () =>
    consumers.moduleRef
      .get(MongoReadService)
      .collection<ViewDocument>(WIDGET_VIEW)
      .find()
      .toArray();

  const saveWidget = (title: string) =>
    ownerQuery(
      `INSERT INTO example_widgets (id, organization_id, title)
       VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title`,
      [widgetId, organizationId, title]
    );

  const create = async (title: string) => {
    await saveWidget(title);
    return consumers.publish(widgetCreatedV1, {
      organizationId,
      title,
      version: 1,
      widgetId,
    });
  };

  const rename = async (title: string) => {
    await saveWidget(title);
    return consumers.publish(widgetRenamedV1, {
      organizationId,
      title,
      version: 2,
      widgetId,
    });
  };

  const drain = () => drainEventDeliveries(consumers.moduleRef);

  beforeAll(async () => {
    await createProjectionTables();
    consumers = await createConsumerTestModule([WidgetViewProjector]);
  });

  afterAll(async () => {
    await consumers?.moduleRef.close();
  });

  beforeEach(async () => {
    widgetId = UniqueEntityID.create().toString();
    await consumers.moduleRef
      .get(MongoReadService)
      .collection(WIDGET_VIEW)
      .deleteMany({});
  });

  it("writes only the state, under the ordering key", async () => {
    await create("First");

    await expect(drain()).resolves.toBe(1);

    // Strict: no control field (processed ids, versions) in the document.
    expect(await documents()).toStrictEqual([
      { _id: widgetId, organizationId, title: "First" },
    ]);
  });

  it("changes nothing when the same event is delivered twice", async () => {
    const eventId = await create("First");
    await drain();
    const before = await documents();

    await redeliver(eventId, WIDGET_VIEW_CONSUMER, widgetId);
    await expect(drain()).resolves.toBe(1);

    expect(before).toHaveLength(1);
    expect(await documents()).toStrictEqual(before);
  });

  it("keeps the current state when an older event arrives last", async () => {
    const createdId = await create("First");
    await withdrawDelivery(createdId, WIDGET_VIEW_CONSUMER);
    await rename("Second");
    await expect(drain()).resolves.toBe(1);

    await redeliver(createdId, WIDGET_VIEW_CONSUMER, widgetId);
    await expect(drain()).resolves.toBe(1);

    expect(await documents()).toStrictEqual([
      { _id: widgetId, organizationId, title: "Second" },
    ]);
  });

  it("replaces the whole document", async () => {
    await consumers.moduleRef
      .get(MongoReadService)
      .collection<ViewDocument & { stale: boolean }>(WIDGET_VIEW)
      .insertOne({ _id: widgetId, stale: true });
    await create("First");

    await drain();

    expect(await documents()).toStrictEqual([
      { _id: widgetId, organizationId, title: "First" },
    ]);
  });

  it("deletes the document when the record is gone, however often", async () => {
    await create("First");
    await drain();
    expect(await documents()).toHaveLength(1);

    const renamedId = await rename("Second");
    await ownerQuery("DELETE FROM example_widgets WHERE id = $1", [widgetId]);
    await drain();
    expect(await documents()).toEqual([]);

    await redeliver(renamedId, WIDGET_VIEW_CONSUMER, widgetId);
    await expect(drain()).resolves.toBe(1);
    expect(await documents()).toEqual([]);
  });

  it("rejects at compile time a state that carries `_id`", () => {
    expectTypeOf<{ title: string }>().toExtend<ViewContent>();
    expectTypeOf<{ _id: string; title: string }>().not.toExtend<ViewContent>();
  });
});
