import { NonRetryableEventError } from "@/shared/application/messaging/non-retryable-event.error";

/** The consumer is registered, but no longer handles this event. */
export class EventHandlerNotFoundError extends NonRetryableEventError {
  constructor(consumer: string, eventName: string) {
    super(`Consumer "${consumer}" has no handler for "${eventName}".`);
    this.name = "EventHandlerNotFoundError";
  }
}

/** The stored envelope does not match the contract of its event. */
export class InvalidEventEnvelopeError extends NonRetryableEventError {
  constructor(eventName: string, options: ErrorOptions) {
    super(`The envelope does not match the contract "${eventName}".`, options);
    this.name = "InvalidEventEnvelopeError";
  }
}
