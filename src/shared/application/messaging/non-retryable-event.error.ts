/**
 * Thrown by a consumer handler when no retry can fix the failure: the delivery
 * goes straight to `FAILED` (ADR-0039, item 5). For a failure that may pass,
 * return `Left` or let the exception through.
 */
export class NonRetryableEventError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "NonRetryableEventError";
  }
}
