/** Why the resilience policy refused or gave up a call before it succeeded. */
export type IntegrationUnavailableReason =
  | "bulkhead_full"
  | "circuit_open"
  | "timeout";

export interface IntegrationUnavailableErrorOptions {
  readonly cause: unknown;
  readonly integration: string;
  readonly reason: IntegrationUnavailableReason;
  /** Seconds until the circuit lets a call through again, when known. */
  readonly retryAfterSeconds?: number | undefined;
}

/**
 * The policy of an integration did not let the call reach the provider, or
 * cancelled it: circuit open, bulkhead full or timeout. Replaces the errors of
 * `cockatiel` (`BrokenCircuitError`, `BulkheadRejectedError`,
 * `TaskCancelledError`), so no caller depends on the library.
 *
 * Infra exception, not a `DomainError`: the HTTP filter answers it with
 * `503 COMMON.SERVICE_UNAVAILABLE` and `Retry-After` (ADR-0035). The body never
 * names the integration: it goes to the log only.
 */
export class IntegrationUnavailableError extends Error {
  readonly integration: string;
  readonly reason: IntegrationUnavailableReason;
  readonly retryAfterSeconds: number | undefined;

  constructor(options: IntegrationUnavailableErrorOptions) {
    super(
      `Integration "${options.integration}" is unavailable (${options.reason}).`,
      { cause: options.cause }
    );
    this.name = "IntegrationUnavailableError";
    this.integration = options.integration;
    this.reason = options.reason;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}
