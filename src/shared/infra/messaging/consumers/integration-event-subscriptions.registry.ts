import { Injectable } from "@nestjs/common";
import {
  type EventSubscription,
  IntegrationEventSubscriptions,
  type RegisteredEventHandler,
} from "@/shared/application/messaging/integration-event-subscriptions";

export interface RegisteredConsumerHandler extends RegisteredEventHandler {
  readonly orderingKeyOf: EventSubscription["orderingKeyOf"];
}

/** Consumer name → event name → handler. */
export type RegisteredConsumers = ReadonlyMap<
  string,
  ReadonlyMap<string, RegisteredConsumerHandler>
>;

/** Thrown by a read of the registry before the consumers were discovered. */
export class SubscriptionsNotReadyError extends Error {
  constructor() {
    super(
      "IntegrationEventSubscriptions was read before the consumers were discovered (onModuleInit). Do not write Integration Events in onModuleInit; use onApplicationBootstrap."
    );
    this.name = "SubscriptionsNotReadyError";
  }
}

/** Filled once, at boot, by the `IntegrationEventConsumersExplorer`. */
@Injectable()
export class IntegrationEventSubscriptionsRegistry extends IntegrationEventSubscriptions {
  private consumers: RegisteredConsumers | undefined;
  private readonly byEvent = new Map<string, EventSubscription[]>();

  publish(consumers: RegisteredConsumers): void {
    this.byEvent.clear();
    for (const [consumer, handlers] of consumers) {
      for (const [eventName, { orderingKeyOf }] of handlers) {
        const subscriptions = this.byEvent.get(eventName) ?? [];
        subscriptions.push({ consumer, orderingKeyOf });
        this.byEvent.set(eventName, subscriptions);
      }
    }
    this.consumers = consumers;
  }

  consumersOf(eventName: string): readonly EventSubscription[] {
    this.ready();
    return this.byEvent.get(eventName) ?? [];
  }

  consumerNames(): readonly string[] {
    return [...this.ready().keys()];
  }

  handlerFor(
    consumer: string,
    eventName: string
  ): RegisteredEventHandler | undefined {
    return this.ready().get(consumer)?.get(eventName);
  }

  private ready(): RegisteredConsumers {
    if (this.consumers === undefined) {
      throw new SubscriptionsNotReadyError();
    }
    return this.consumers;
  }
}
