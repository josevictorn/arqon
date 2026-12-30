import { Injectable } from "@nestjs/common";
import type { Document, Filter } from "mongodb";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import { type Either, right } from "@/shared/core/logic/either";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import type { ViewContent, ViewDocument } from "./view-content";

/**
 * Base of a projector whose view is a **log**, one document per event
 * (ADR-0039, item 7). The `_id` is the `eventId`, so a repeated delivery finds
 * the document and changes nothing.
 *
 * A **maintenance** handler (ADR-0040, item 5) changes documents already
 * written, with `erase` or `mask`. If its `orderingKey` is not the one of the
 * logs, the spec of the module describes the guard against a late log.
 *
 * `@Injectable()` here lets a subclass without a constructor inherit the
 * injection of this one.
 *
 * @example
 * ```ts
 * @OnIntegrationEvent(passwordChangedV1)
 * onPasswordChanged(event: PasswordChangedV1) {
 *   return this.append(event, toSecurityLogEntry(event));
 * }
 * ```
 */
@Injectable()
export abstract class AppendProjector<TEntry extends ViewContent> {
  /** Collection of the log. */
  protected abstract readonly view: string;

  private readonly mongo: MongoReadService;

  constructor(mongo: MongoReadService) {
    this.mongo = mongo;
  }

  /** Writes `entry` once; the first delivery wins. */
  protected async append(
    { eventId }: Pick<IntegrationEventEnvelope, "eventId">,
    entry: TEntry
  ): Promise<Either<never, void>> {
    await this.mongo
      .collection<ViewDocument>(this.view)
      .updateOne({ _id: eventId }, { $setOnInsert: entry }, { upsert: true });
    return right(undefined);
  }

  /** Maintenance: deletes the documents that match `filter`. */
  protected async erase(
    filter: Filter<Document>
  ): Promise<Either<never, void>> {
    assertSelective(this.view, filter);
    await this.mongo.collection(this.view).deleteMany(filter);
    return right(undefined);
  }

  /**
   * Maintenance: overwrites fields of the documents that match `filter`.
   * `values` (dotted paths allowed) are fixed or reread, never a delta.
   */
  protected async mask(
    filter: Filter<Document>,
    values: Readonly<Record<string, unknown>>
  ): Promise<Either<never, void>> {
    assertSelective(this.view, filter);
    await this.mongo.collection(this.view).updateMany(filter, { $set: values });
    return right(undefined);
  }
}

/** The driver sends `undefined` as `null`, which matches a missing field. */
const assertSelective = (view: string, filter: Filter<Document>): void => {
  const conditions = Object.values(filter);
  if (conditions.length === 0 || conditions.includes(undefined)) {
    throw new Error(
      `"${view}": a maintenance filter needs at least one condition, and none may be undefined.`
    );
  }
};
