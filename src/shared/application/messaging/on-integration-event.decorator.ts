import { SetMetadata } from "@nestjs/common";
import type { z } from "zod";
import type { IntegrationEventOf } from "@/shared/contracts/events/define-integration-event-contract";
import type { EventName } from "@/shared/core/events/event-name";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import type { Either } from "@/shared/core/logic/either";

export const ON_INTEGRATION_EVENT_METADATA = Symbol(
  "ON_INTEGRATION_EVENT_METADATA"
);

/** What a consumer needs from any `defineIntegrationEventContract` result. */
export interface ConsumableEventContract {
  readonly eventName: EventName;
  readonly parse: (
    input: unknown
  ) => Either<z.ZodError, IntegrationEventEnvelope<unknown>>;
  readonly payloadSchema: z.ZodType;
}

/** The delivery being handled (ADR-0039). */
export interface DeliveryInfo {
  /** Starts at 1. */
  readonly attempt: number;
  readonly consumer: string;
  /** The key a `StateProjector` rereads and writes. */
  readonly orderingKey: string;
}

/**
 * Handles one delivery, inside its transaction. `Left`, an exception or a
 * timeout is retried with backoff; an expected case with no effect returns
 * `right`; `NonRetryableEventError` fails the delivery for good.
 */
export type IntegrationEventHandler<C extends ConsumableEventContract> = (
  event: IntegrationEventOf<C>,
  delivery: DeliveryInfo
) => Promise<Either<unknown, unknown>>;

export interface OnIntegrationEventOptions<C extends ConsumableEventContract> {
  /**
   * Deliveries with the same `(consumer, orderingKey)` run one at a time, in
   * order. Default: `event.aggregateId`. A `StateProjector` uses the key of
   * the document, or of the group that owns the documents (ADR-0040).
   *
   * Runs when the event is **written** (in the transaction of the Command),
   * not in the worker: it must be a pure function of the envelope, no I/O.
   */
  readonly orderingKey?: (event: IntegrationEventOf<C>) => string;
}

export interface OnIntegrationEventMetadata {
  readonly contract: ConsumableEventContract;
  readonly orderingKey: (event: IntegrationEventEnvelope<unknown>) => string;
}

const byAggregateId = (event: IntegrationEventEnvelope<unknown>): string =>
  event.aggregateId;

/**
 * Subscribes a method of an `@IntegrationEventConsumer` class to the event of
 * `contract` (ADR-0038): one contract per method, one method per event in each
 * consumer. Only stores metadata.
 *
 * @throws Error when the method already has an `@OnIntegrationEvent`.
 */
export const OnIntegrationEvent =
  <C extends ConsumableEventContract>(
    contract: C,
    options: OnIntegrationEventOptions<C> = {}
  ) =>
  <H extends IntegrationEventHandler<C>>(
    target: object,
    key: string,
    descriptor: TypedPropertyDescriptor<H>
  ): void => {
    const method = descriptor.value;
    if (
      method !== undefined &&
      Reflect.hasOwnMetadata(ON_INTEGRATION_EVENT_METADATA, method)
    ) {
      throw new Error(
        `${target.constructor.name}.${key} has more than one @OnIntegrationEvent: use one method per contract (ADR-0038).`
      );
    }
    const metadata: OnIntegrationEventMetadata = {
      contract,
      // The registry only calls it with an envelope of `contract`.
      orderingKey: (options.orderingKey ??
        byAggregateId) as OnIntegrationEventMetadata["orderingKey"],
    };
    SetMetadata(ON_INTEGRATION_EVENT_METADATA, metadata)(
      target,
      key,
      descriptor
    );
  };
