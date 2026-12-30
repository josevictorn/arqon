import { Injectable } from "@nestjs/common";
import { IntegrationEventConsumer } from "@/shared/application/messaging/integration-event-consumer.decorator";
import { OnIntegrationEvent } from "@/shared/application/messaging/on-integration-event.decorator";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { type Either, left, right } from "@/shared/core/logic/either";
import {
  type WidgetCreatedV1,
  type WidgetRenamedV1,
  widgetCreatedV1,
  widgetRenamedV1,
} from "@/test/support/event-contracts/widget-events.contract";
import { WidgetActivitiesRepository } from "../repositories/widget-activities.repository";

export const WIDGET_ACTIVITY_CONSUMER = "example.widget-activity-subscriber";

/** One row per event, in the transaction of the delivery (ADR-0039, item 6). */
@Injectable()
@IntegrationEventConsumer({ name: WIDGET_ACTIVITY_CONSUMER })
export class ExampleWidgetActivitySubscriber {
  /**
   * Set by the test: how many of the next attempts fail, by widget id. They
   * fail **after** the write, so only the rollback keeps the row out.
   */
  readonly failures = new Map<string, number>();

  constructor(
    private readonly uow: UnitOfWork,
    private readonly activities: WidgetActivitiesRepository
  ) {}

  @OnIntegrationEvent(widgetCreatedV1)
  onCreated(event: WidgetCreatedV1): Promise<Either<unknown, void>> {
    return this.record(event);
  }

  @OnIntegrationEvent(widgetRenamedV1)
  onRenamed(event: WidgetRenamedV1): Promise<Either<unknown, void>> {
    return this.record(event);
  }

  private record({
    aggregateId,
    eventId,
    payload,
  }: WidgetCreatedV1 | WidgetRenamedV1): Promise<Either<unknown, void>> {
    return this.uow.execute<unknown, void>(async () => {
      await this.activities.add({ ...payload, eventId, widgetId: aggregateId });
      const remaining = this.failures.get(aggregateId) ?? 0;
      if (remaining > 0) {
        this.failures.set(aggregateId, remaining - 1);
        return left(new Error("Failure asked by the test"));
      }
      return right(undefined);
    });
  }
}
