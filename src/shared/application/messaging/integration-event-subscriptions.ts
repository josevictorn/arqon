import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import type { Either } from "@/shared/core/logic/either";
import type {
  ConsumableEventContract,
  DeliveryInfo,
} from "./on-integration-event.decorator";

export interface EventSubscription {
  /** Persisted consumer name, `<ctx>.<kebab-name>`. */
  readonly consumer: string;
  /** Pure function of the envelope; runs when the event is written. */
  readonly orderingKeyOf: (
    envelope: IntegrationEventEnvelope<unknown>
  ) => string;
}

export interface RegisteredEventHandler {
  /** Validates the stored envelope before `handle`. */
  readonly contract: ConsumableEventContract;
  /** The method, bound to its consumer. `event` must come from `contract.parse`. */
  readonly handle: (
    event: IntegrationEventEnvelope<unknown>,
    delivery: DeliveryInfo
  ) => Promise<Either<unknown, unknown>>;
}

/**
 * Who consumes each Integration Event (ADR-0039, item 3), in the API (fan-out
 * of the deliveries) and in the worker (execution). Filled in `onModuleInit`:
 * every method throws if called before that, because an empty answer would
 * write an event without its deliveries.
 */
export abstract class IntegrationEventSubscriptions {
  /** Empty when nobody consumes the event. */
  abstract consumersOf(eventName: string): readonly EventSubscription[];

  abstract consumerNames(): readonly string[];

  /** `undefined` when the consumer is unknown or does not handle the event. */
  abstract handlerFor(
    consumer: string,
    eventName: string
  ): RegisteredEventHandler | undefined;
}
