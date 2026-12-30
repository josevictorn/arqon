import { Injectable } from "@nestjs/common";
import { IntegrationEventConsumer } from "@/shared/application/messaging/integration-event-consumer.decorator";
import {
  type DeliveryInfo,
  type IntegrationEventHandler,
  OnIntegrationEvent,
} from "@/shared/application/messaging/on-integration-event.decorator";
import { type Either, right } from "@/shared/core/logic/either";
import {
  type WidgetCreatedV1,
  type WidgetRenamedV1,
  widgetCreatedV1,
  widgetRenamedV1,
} from "./event-contracts/widget-events.contract";

export interface HandledEvent {
  readonly delivery: DeliveryInfo;
  readonly eventId: string;
  readonly method: string;
}

/** Two events: default ordering key in one, `organizationId` in the other. */
@Injectable()
@IntegrationEventConsumer({ name: "example.widget-recorder" })
export class WidgetRecorderConsumer {
  readonly handled: HandledEvent[] = [];

  @OnIntegrationEvent(widgetCreatedV1)
  onCreated(
    event: WidgetCreatedV1,
    delivery: DeliveryInfo
  ): Promise<Either<never, void>> {
    return this.record("onCreated", event.eventId, delivery);
  }

  @OnIntegrationEvent(widgetRenamedV1, {
    orderingKey: ({ payload }) => payload.organizationId,
  })
  onRenamed(
    event: WidgetRenamedV1,
    delivery: DeliveryInfo
  ): Promise<Either<never, void>> {
    return this.record("onRenamed", event.eventId, delivery);
  }

  private record(
    method: string,
    eventId: string,
    delivery: DeliveryInfo
  ): Promise<Either<never, void>> {
    this.handled.push({ delivery, eventId, method });
    return Promise.resolve(right(undefined));
  }
}

/** Runs whatever the test puts in `script`; by default, nothing. */
@Injectable()
@IntegrationEventConsumer({ name: "example.widget-scripted" })
export class ScriptedWidgetConsumer {
  script: IntegrationEventHandler<typeof widgetCreatedV1> = () =>
    Promise.resolve(right(undefined));

  @OnIntegrationEvent(widgetCreatedV1)
  onCreated(
    event: WidgetCreatedV1,
    delivery: DeliveryInfo
  ): Promise<Either<unknown, unknown>> {
    return this.script(event, delivery);
  }
}
