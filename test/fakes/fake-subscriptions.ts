import {
  type EventSubscription,
  IntegrationEventSubscriptions,
} from "@/shared/application/messaging/integration-event-subscriptions";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";

/** A consumer name (ordered by `aggregateId`) or a name with its own key. */
export type FakeSubscription =
  | string
  | {
      readonly consumer: string;
      readonly orderingKey: (
        envelope: IntegrationEventEnvelope<unknown>
      ) => string;
    };

class FakeSubscriptions extends IntegrationEventSubscriptions {
  private readonly byEvent: ReadonlyMap<string, readonly EventSubscription[]>;

  constructor(byEvent: ReadonlyMap<string, readonly EventSubscription[]>) {
    super();
    this.byEvent = byEvent;
  }

  consumersOf(eventName: string): readonly EventSubscription[] {
    return this.byEvent.get(eventName) ?? [];
  }

  consumerNames(): readonly string[] {
    const names = [...this.byEvent.values()].flat().map((s) => s.consumer);
    return [...new Set(names)];
  }

  handlerFor(): undefined {
    // The fake only answers who consumes: it runs no handler.
  }
}

/**
 * Registry for tests that write events, without decorators or Nest:
 * `fakeSubscriptions({ "billing.x.done.v1": ["billing.overview"] })`.
 */
export const fakeSubscriptions = (
  consumers: Readonly<Record<string, readonly FakeSubscription[]>> = {}
): IntegrationEventSubscriptions =>
  new FakeSubscriptions(
    new Map(
      Object.entries(consumers).map(([eventName, subscriptions]) => [
        eventName,
        subscriptions.map((subscription) =>
          typeof subscription === "string"
            ? {
                consumer: subscription,
                orderingKeyOf: ({ aggregateId }) => aggregateId,
              }
            : {
                consumer: subscription.consumer,
                orderingKeyOf: subscription.orderingKey,
              }
        ),
      ])
    )
  );
