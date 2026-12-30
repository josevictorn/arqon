import { Injectable } from "@nestjs/common";
import type { DeliveryInfo } from "@/shared/application/messaging/on-integration-event.decorator";
import { type Either, right } from "@/shared/core/logic/either";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import type { ViewContent, ViewDocument } from "./view-content";

/**
 * Base of a projector whose view shows the **current state** (ADR-0039, item
 * 7), one document per `orderingKey`. The event only tells that something
 * changed: `refresh` rereads the state and replaces the whole document, so a
 * repeated or late delivery ends in the same document.
 *
 * Every handler that feeds the view must use the document key as its
 * `orderingKey`, and a view has a single projector.
 *
 * The write to MongoDB is not part of the transaction of the delivery: if the
 * commit fails, the delivery runs again and rereads the state.
 * `@Injectable()` here lets a subclass without a constructor inherit the
 * injection of this one.
 *
 * @example
 * ```ts
 * @OnIntegrationEvent(invoicePaidV1, {
 *   orderingKey: ({ payload }) => payload.organizationId,
 * })
 * onInvoicePaid(_event: InvoicePaidV1, delivery: DeliveryInfo) {
 *   return this.refresh(delivery);
 * }
 * ```
 */
@Injectable()
export abstract class StateProjector<TView extends ViewContent> {
  /** Collection of the view. */
  protected abstract readonly view: string;

  private readonly mongo: MongoReadService;

  constructor(mongo: MongoReadService) {
    this.mongo = mongo;
  }

  /**
   * Current state of `key`, or `null` when the record is gone. Reads the
   * PostgreSQL of the module (`PrismaService.client`), in as many queries as
   * needed, and other modules only through a Facade; never the event.
   */
  protected abstract loadState(key: string): Promise<TView | null>;

  /** Makes the document of `delivery.orderingKey` equal to the state. */
  protected async refresh({
    orderingKey,
  }: DeliveryInfo): Promise<Either<never, void>> {
    const state = await this.loadState(orderingKey);
    const collection = this.mongo.collection<ViewDocument>(this.view);
    if (state === null) {
      await collection.deleteOne({ _id: orderingKey });
    } else {
      await collection.replaceOne({ _id: orderingKey }, state, {
        upsert: true,
      });
    }
    return right(undefined);
  }
}
