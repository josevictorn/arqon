import type {
  EventSubscription,
  IntegrationEventSubscriptions,
} from "@/shared/application/messaging/integration-event-subscriptions";
import { InvalidOrderingKeyError } from "@/shared/application/unit-of-work";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";

/** One (event, consumer) pair to be written to `event_deliveries`. */
export interface EventDeliveryDraft {
  readonly consumer: string;
  readonly eventId: string;
  readonly eventName: string;
  readonly orderingKey: string;
}

const orderingKeyFor = (
  { consumer, orderingKeyOf }: EventSubscription,
  envelope: IntegrationEventEnvelope<unknown>
): string => {
  const target = { consumer, eventName: envelope.eventName };
  let key: unknown;
  try {
    key = orderingKeyOf(envelope);
  } catch (error) {
    throw new InvalidOrderingKeyError(target, { cause: error });
  }
  if (typeof key !== "string" || key === "") {
    throw new InvalidOrderingKeyError(target);
  }
  return key;
};

/**
 * Fan-out of ADR-0039, item 3: one delivery per registered consumer of each
 * event, in event order. Shared by the `PrismaUnitOfWork` and the
 * `FakeUnitOfWork`, so both follow the same rules.
 *
 * @throws InvalidOrderingKeyError when an `orderingKey` throws or does not
 * return a non-empty string.
 */
export const buildEventDeliveries = (
  envelopes: readonly IntegrationEventEnvelope<unknown>[],
  subscriptions: IntegrationEventSubscriptions
): EventDeliveryDraft[] =>
  envelopes.flatMap((envelope) =>
    subscriptions.consumersOf(envelope.eventName).map((subscription) => ({
      consumer: subscription.consumer,
      eventId: envelope.eventId,
      eventName: envelope.eventName,
      orderingKey: orderingKeyFor(subscription, envelope),
    }))
  );
