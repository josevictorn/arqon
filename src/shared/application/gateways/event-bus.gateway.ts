/**
 * One message for the event bus (T4.01a). `value` is opaque bytes here: the
 * serialization (Schema Registry framing) is T4.02's.
 */
export interface OutboundMessage {
  readonly headers: Readonly<Record<string, string>>;
  /** Partition key: messages with the same key keep their order. */
  readonly key: string;
  /** Logical topic (`<ctx>.<aggregate>.<event>.v<n>`); the adapter prefixes it. */
  readonly topic: string;
  readonly value: Uint8Array;
}

/** The broker acknowledged the message (`acks=all`). */
export interface DeliveredMessage {
  readonly offset: string;
  readonly partition: number;
  readonly status: "delivered";
  /** Logical topic, as given in the `OutboundMessage`. */
  readonly topic: string;
}

/** The message was not delivered (timeout, unknown topic, broker error...). */
export interface FailedMessage {
  readonly error: Error;
  readonly status: "failed";
  /** Logical topic, as given in the `OutboundMessage`. */
  readonly topic: string;
}

export type PublishResult = DeliveredMessage | FailedMessage;

/** `publish` called before the bus connected or after it was closed. */
export class EventBusClosedError extends Error {
  constructor() {
    super("The event bus is not connected (closed or not initialized yet).");
    this.name = "EventBusClosedError";
  }
}

/**
 * Publishes messages to the event bus (ADR-0004: the only door to the Kafka
 * producer). Only the Outbox relay (T4.03b) uses it: nobody publishes
 * directly from a use case.
 */
export abstract class EventBusGateway {
  /**
   * Sends every message and waits for the acknowledgement of each one.
   * Resolves with one result per message, in the same order (`results[i]`
   * belongs to `messages[i]`); a failed delivery is a `failed` result, never
   * a rejection. Messages with the same `topic` and `key` are delivered in
   * the order given.
   *
   * @throws EventBusClosedError when the bus is not connected.
   * @throws Error on a programming error (an invalid message).
   */
  abstract publish(
    messages: readonly OutboundMessage[]
  ): Promise<readonly PublishResult[]>;
}
