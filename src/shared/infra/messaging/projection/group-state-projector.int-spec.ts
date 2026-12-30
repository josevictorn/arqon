import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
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
  OrganizationWidgetsProjector,
  WIDGET_COUNTER_VIEW,
  WIDGET_GROUP_CONSUMER,
  WIDGET_GROUP_VIEW,
  type WidgetView,
} from "@/test/support/projection-fixtures";
import type { GroupDocument } from "./group-state-projector";
import type { ViewDocument } from "./view-content";

/** Calls the operations of the base without an event. */
class ExposedGroupProjector extends OrganizationWidgetsProjector {
  refreshIds(orderingKey: string, ids: string[]) {
    return this.refreshDocuments({ orderingKey }, this.widgets, ids);
  }

  refreshAll(orderingKey: string) {
    return this.refreshGroup({ orderingKey }, this.widgets);
  }

  remove(orderingKey: string) {
    return this.removeGroup({ orderingKey }, this.widgets);
  }

  /** `refreshGroup` with a loader that answers `pages`, whatever is asked. */
  refreshFrom(orderingKey: string, pages: GroupDocument<WidgetView>[][]) {
    return this.refreshGroup(
      { orderingKey },
      {
        ...this.widgets,
        loadPage: () => Promise.resolve(pages.shift() ?? []),
      }
    );
  }
}

const newId = () => UniqueEntityID.create().toString();
const newSortedIds = (count: number) =>
  Array.from({ length: count }, newId).sort();

describe("GroupStateProjector (int)", () => {
  let consumers: ConsumerTestModule;
  let projector: ExposedGroupProjector;
  let organizationId: string;
  let otherOrganizationId: string;
  let otherWidgetId: string;

  const collection = <T extends ViewDocument>(name: string) =>
    consumers.moduleRef.get(MongoReadService).collection<T>(name);

  const documentsOf = (group: string, name = WIDGET_GROUP_VIEW) =>
    collection<ViewDocument & { organizationId: string }>(name)
      .find({ organizationId: group })
      .sort({ _id: 1 })
      .toArray();

  const saveWidget = (id: string, title: string, group = organizationId) =>
    ownerQuery(
      `INSERT INTO example_widgets (id, organization_id, title)
       VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title`,
      [id, group, title]
    );

  const deleteWidget = (id: string) =>
    ownerQuery("DELETE FROM example_widgets WHERE id = $1", [id]);

  /** A document that the PostgreSQL does not have (or has with other data). */
  const insertStale = (id: string, group = organizationId) =>
    collection<ViewDocument & WidgetView>(WIDGET_GROUP_VIEW).insertOne({
      _id: id,
      organizationId: group,
      title: "Stale",
    });

  const view = (id: string, title: string) => ({
    _id: id,
    organizationId,
    title,
  });

  const publish = (
    contract: typeof widgetCreatedV1 | typeof widgetRenamedV1,
    widgetId: string,
    version: number
  ) =>
    consumers.publish(contract, {
      organizationId,
      title: "From the event",
      version,
      widgetId,
    });

  const drain = () => drainEventDeliveries(consumers.moduleRef);

  beforeAll(async () => {
    await createProjectionTables();
    consumers = await createConsumerTestModule([OrganizationWidgetsProjector]);
    projector = new ExposedGroupProjector(
      consumers.moduleRef.get(MongoReadService),
      consumers.moduleRef.get(PrismaService)
    );
  });

  afterAll(async () => {
    await consumers?.moduleRef.close();
  });

  beforeEach(async () => {
    await ownerQuery("DELETE FROM event_deliveries");
    await ownerQuery("DELETE FROM example_widgets");
    await collection(WIDGET_GROUP_VIEW).deleteMany({});
    await collection(WIDGET_COUNTER_VIEW).deleteMany({});
    organizationId = newId();
    otherOrganizationId = newId();
    otherWidgetId = newId();
    // Not in the PostgreSQL: any delete that reached it would remove it.
    await insertStale(otherWidgetId, otherOrganizationId);
  });

  const expectOtherGroupUntouched = async () => {
    expect(await documentsOf(otherOrganizationId)).toStrictEqual([
      {
        _id: otherWidgetId,
        organizationId: otherOrganizationId,
        title: "Stale",
      },
    ]);
  };

  describe("refreshDocuments", () => {
    it("creates, replaces and deletes only the given ids, across batches", async () => {
      const [created, replaced, gone, untouched] = newSortedIds(4) as [
        string,
        string,
        string,
        string,
      ];
      await saveWidget(created, "Created");
      await saveWidget(replaced, "Replaced");
      await saveWidget(untouched, "Newer in PG");
      await insertStale(replaced);
      await insertStale(gone);
      await insertStale(untouched);

      const ids = [created, replaced, gone, created];
      const expected = [
        view(created, "Created"),
        view(replaced, "Replaced"),
        view(untouched, "Stale"),
      ];
      await projector.refreshIds(organizationId, ids);
      expect(await documentsOf(organizationId)).toStrictEqual(expected);

      await projector.refreshIds(organizationId, ids);
      expect(await documentsOf(organizationId)).toStrictEqual(expected);
      await expectOtherGroupUntouched();
    });

    it("does nothing without ids", async () => {
      const id = newId();
      await insertStale(id);

      await projector.refreshIds(organizationId, []);

      expect(await documentsOf(organizationId)).toHaveLength(1);
    });

    it("does not delete a document of another group", async () => {
      await projector.refreshIds(organizationId, [otherWidgetId]);

      await expectOtherGroupUntouched();
    });

    it("fails instead of overwriting an `_id` of another group", async () => {
      await saveWidget(otherWidgetId, "Mine now");

      await expect(
        projector.refreshIds(organizationId, [otherWidgetId])
      ).rejects.toMatchObject({ code: 11_000 });

      expect(await documentsOf(organizationId)).toEqual([]);
      await expectOtherGroupUntouched();
    });
  });

  describe("refreshGroup", () => {
    it("rereads a group larger than the batch: creates, replaces, deletes", async () => {
      const ids = newSortedIds(9);
      // Stale before, between and after the pages of the source.
      const stale = [0, 3, 4, 8].map((index) => ids[index] as string);
      const kept = ids.filter((id) => !stale.includes(id));
      for (const id of kept) {
        // biome-ignore lint/performance/noAwaitInLoops: a handful of fixture rows.
        await saveWidget(id, `Title ${id}`);
      }
      for (const id of [...stale, kept[1] as string]) {
        // biome-ignore lint/performance/noAwaitInLoops: a handful of fixture rows.
        await insertStale(id);
      }
      const expected = kept.map((id) => view(id, `Title ${id}`));

      await projector.refreshAll(organizationId);
      expect(await documentsOf(organizationId)).toStrictEqual(expected);

      await projector.refreshAll(organizationId);
      expect(await documentsOf(organizationId)).toStrictEqual(expected);
      await expectOtherGroupUntouched();
    });

    it("deletes every document when the group is empty in the source", async () => {
      await insertStale(newId());
      await insertStale(newId());

      await projector.refreshAll(organizationId);

      expect(await documentsOf(organizationId)).toEqual([]);
      await expectOtherGroupUntouched();
    });

    it("refuses a page out of order and deletes nothing", async () => {
      const [first, stale, last] = newSortedIds(3) as [string, string, string];
      await insertStale(stale);
      const document = (id: string) => ({
        content: { organizationId, title: "New" },
        id,
      });

      await expect(
        projector.refreshFrom(organizationId, [
          [document(last), document(first)],
        ])
      ).rejects.toThrow("ascending");

      expect(await documentsOf(organizationId)).toStrictEqual([
        view(stale, "Stale"),
      ]);
    });

    it("refuses a loader that ignores `after`", async () => {
      const page = [{ content: { organizationId, title: "New" }, id: newId() }];

      await expect(
        projector.refreshFrom(organizationId, [page, page])
      ).rejects.toThrow("ascending");
    });

    it("refuses a document loaded from another group", async () => {
      await expect(
        projector.refreshFrom(organizationId, [
          [
            {
              content: { organizationId: otherOrganizationId, title: "Leak" },
              id: newId(),
            },
          ],
        ])
      ).rejects.toThrow("does not belong");

      expect(await documentsOf(organizationId)).toEqual([]);
      await expectOtherGroupUntouched();
    });
  });

  describe("removeGroup", () => {
    it("deletes the group even if the source still has it", async () => {
      const id = newId();
      await saveWidget(id, "Still in PG");
      await insertStale(id);

      await projector.remove(organizationId);
      await projector.remove(organizationId);

      expect(await documentsOf(organizationId)).toEqual([]);
      await expectOtherGroupUntouched();
    });
  });

  describe("two views fed by deliveries", () => {
    const counter = () => documentsOf(organizationId, WIDGET_COUNTER_VIEW);
    const count = (widgetCount: number) => [
      { _id: organizationId, organizationId, widgetCount },
    ];

    it("recounts instead of incrementing: repeated and late deliveries", async () => {
      const [first, second] = newSortedIds(2) as [string, string];
      await saveWidget(first, "First");
      const firstId = await publish(widgetCreatedV1, first, 1);
      await withdrawDelivery(firstId, WIDGET_GROUP_CONSUMER);
      await saveWidget(second, "Second");
      const secondId = await publish(widgetCreatedV1, second, 1);
      await expect(drain()).resolves.toBe(1);
      expect(await counter()).toStrictEqual(count(2));

      // Late, then repeated.
      await redeliver(firstId, WIDGET_GROUP_CONSUMER, organizationId);
      await redeliver(secondId, WIDGET_GROUP_CONSUMER, organizationId);
      await expect(drain()).resolves.toBe(2);

      expect(await counter()).toStrictEqual(count(2));
      expect(await documentsOf(organizationId)).toStrictEqual([
        view(first, "First"),
        view(second, "Second"),
      ]);
    });

    it("rereads the whole group and drops the counter of an empty one", async () => {
      const ids = newSortedIds(3) as [string, string, string];
      for (const id of ids) {
        // biome-ignore lint/performance/noAwaitInLoops: a handful of fixture rows.
        await saveWidget(id, "Title");
      }
      await publish(widgetRenamedV1, ids[0], 2);
      await drain();
      expect(await documentsOf(organizationId)).toHaveLength(3);
      expect(await counter()).toStrictEqual(count(3));

      await Promise.all(ids.map(deleteWidget));
      await publish(widgetRenamedV1, ids[0], 3);
      await expect(drain()).resolves.toBe(1);

      expect(await documentsOf(organizationId)).toEqual([]);
      expect(await counter()).toEqual([]);
      await expectOtherGroupUntouched();
    });
  });
});
