import { Injectable } from "@nestjs/common";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import { type Either, right } from "@/shared/core/logic/either";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import type { ViewContent, ViewDocument } from "./view-content";

/**
 * Base of a projector whose view is a **log**, one document per event
 * (ADR-0039, item 7). The `_id` is the `eventId`, so a repeated delivery finds
 * the document and changes nothing.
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
}
