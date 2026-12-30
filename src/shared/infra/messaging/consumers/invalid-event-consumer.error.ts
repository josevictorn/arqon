/** Thrown at boot by a consumer that breaks the rules of ADR-0038/ADR-0039. */
export class InvalidEventConsumerError extends Error {
  constructor(className: string, reason: string) {
    super(`Invalid Integration Event consumer ${className}: ${reason}`);
    this.name = "InvalidEventConsumerError";
  }
}
