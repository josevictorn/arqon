import { Injectable } from "@nestjs/common";
import type { Filter } from "mongodb";
import type { DeliveryInfo } from "@/shared/application/messaging/on-integration-event.decorator";
import { type Either, right } from "@/shared/core/logic/either";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import type { ViewContent, ViewDocument } from "./view-content";

type Group = Pick<DeliveryInfo, "orderingKey">;

/** One document reread from the source, its `_id` apart from the content. */
export interface GroupDocument<TView extends ViewContent> {
  readonly content: TView;
  readonly id: string;
}

export interface GroupPage {
  /** `id` of the last document of the previous page; `null` in the first. */
  readonly after: string | null;
  readonly limit: number;
}

/** A view whose documents belong to groups, one per `orderingKey` (ADR-0040). */
export interface GroupView<TView extends ViewContent> {
  readonly collection: string;
  /** Field of the content that holds the group key. */
  readonly groupField: keyof TView & string;
  /** The documents of `groupKey` among `ids`; the missing ones are deleted. */
  readonly loadByIds: (
    groupKey: string,
    ids: readonly string[]
  ) => Promise<readonly GroupDocument<TView>[]>;
}

/** A view that can also be reread as a whole, with `refreshGroup`. */
export interface PagedGroupView<TView extends ViewContent>
  extends GroupView<TView> {
  /**
   * The next documents of `groupKey` with `id > after`, in ascending order of
   * `id`. An **empty** page ends the group: everything after it is deleted, so
   * filter in the query, never on the page. The order is the binary one of
   * MongoDB: `uuid` columns have it, `text` ones need `COLLATE "C"`.
   */
  readonly loadPage: (
    groupKey: string,
    page: GroupPage
  ) => Promise<readonly GroupDocument<TView>[]>;
}

const DEFAULT_BATCH_SIZE = 500;

/**
 * Base of a projector whose events affect **several documents** (ADR-0040).
 * The `orderingKey` of every handler is the key of the group that owns the
 * documents, so two deliveries never write the same document at once. The
 * handler tells what to reread: some ids or the whole group.
 *
 * It may own several views, all of the same group. Every write and delete is
 * filtered by the group: an `_id` that belongs to another one fails with a
 * duplicate key instead of being overwritten.
 *
 * As in the `StateProjector`, the state comes from the PostgreSQL of the
 * module or from a Facade, never from the event, and the write to MongoDB is
 * not part of the transaction of the delivery.
 *
 * @example
 * ```ts
 * @OnIntegrationEvent(memberRemovedV1, {
 *   orderingKey: ({ payload }) => payload.organizationId,
 * })
 * async onMemberRemoved(event: MemberRemovedV1, delivery: DeliveryInfo) {
 *   await this.refreshDocuments(delivery, this.members, [memberIdOf(event)]);
 *   return this.refreshDocuments(delivery, this.summary, [delivery.orderingKey]);
 * }
 * ```
 */
@Injectable()
export abstract class GroupStateProjector {
  /** Documents read and written at a time. */
  protected readonly batchSize: number = DEFAULT_BATCH_SIZE;

  private readonly mongo: MongoReadService;

  constructor(mongo: MongoReadService) {
    this.mongo = mongo;
  }

  /** Replaces the documents of `ids` that exist and deletes the others. */
  protected async refreshDocuments<TView extends ViewContent>(
    { orderingKey }: Group,
    view: GroupView<TView>,
    ids: readonly string[]
  ): Promise<Either<never, void>> {
    const pending = [...new Set(ids)];
    while (pending.length > 0) {
      const batch = pending.splice(0, this.batchSize);
      // biome-ignore lint/performance/noAwaitInLoops: one batch in memory at a time.
      const documents = await view.loadByIds(orderingKey, batch);
      await this.replace(orderingKey, view, documents);
      const found = new Set(documents.map(({ id }) => id));
      await this.deleteWhere(orderingKey, view, {
        _id: { $in: batch.filter((id) => !found.has(id)) },
      });
    }
    return right(undefined);
  }

  /**
   * Makes the whole group equal to the source, one page at a time. Each page
   * also deletes the documents in its range of `_id` that did not come in it.
   *
   * @throws Error when a page is not in ascending order after the previous
   *   one: its range would delete valid documents.
   */
  protected async refreshGroup<TView extends ViewContent>(
    { orderingKey }: Group,
    view: PagedGroupView<TView>
  ): Promise<Either<never, void>> {
    let after: string | null = null;
    let last: string | undefined;
    do {
      const documents: readonly GroupDocument<TView>[] =
        // biome-ignore lint/performance/noAwaitInLoops: one page in memory at a time.
        await view.loadPage(orderingKey, { after, limit: this.batchSize });
      const ids = documents.map(({ id }) => id);
      assertAscending(view, after, ids);
      await this.replace(orderingKey, view, documents);
      last = ids.at(-1);
      await this.deleteWhere(orderingKey, view, {
        _id: {
          $nin: ids,
          ...(after !== null && { $gt: after }),
          ...(last !== undefined && { $lte: last }),
        },
      });
      after = last ?? null;
    } while (last !== undefined);
    return right(undefined);
  }

  /**
   * Deletes every document of the group without reading the source: for when
   * the event itself means that nothing may be left (e.g. an anonymized user).
   */
  protected async removeGroup<TView extends ViewContent>(
    { orderingKey }: Group,
    view: Pick<GroupView<TView>, "collection" | "groupField">
  ): Promise<Either<never, void>> {
    await this.deleteWhere(orderingKey, view, {});
    return right(undefined);
  }

  private async replace<TView extends ViewContent>(
    groupKey: string,
    view: GroupView<TView>,
    documents: readonly GroupDocument<TView>[]
  ): Promise<void> {
    if (documents.length === 0) {
      return;
    }
    for (const { content, id } of documents) {
      if (content[view.groupField] !== groupKey) {
        throw new Error(
          `"${view.collection}": the document "${id}" was loaded for a group it does not belong to. Filter the query by "${view.groupField}".`
        );
      }
    }
    await this.mongo.collection<ViewDocument>(view.collection).bulkWrite(
      documents.map(({ content, id }) => ({
        replaceOne: {
          filter: { _id: id, [view.groupField]: groupKey },
          replacement: content,
          upsert: true,
        },
      }))
    );
  }

  private async deleteWhere(
    groupKey: string,
    view: { readonly collection: string; readonly groupField: string },
    filter: Filter<ViewDocument>
  ): Promise<void> {
    await this.mongo
      .collection<ViewDocument>(view.collection)
      .deleteMany({ ...filter, [view.groupField]: groupKey });
  }
}

const assertAscending = (
  { collection }: { readonly collection: string },
  after: string | null,
  ids: readonly string[]
): void => {
  let previous = after;
  for (const id of ids) {
    if (previous !== null && id <= previous) {
      throw new Error(
        `"${collection}": loadPage must return ids in ascending binary order, after the previous page ("${id}" came after "${previous}").`
      );
    }
    previous = id;
  }
};
