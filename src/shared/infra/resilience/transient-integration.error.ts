/** Why a call to an external provider failed in a way that may pass. */
export type TransientIntegrationFailure =
  | "network"
  | "rate_limited"
  | "server_error"
  | "timeout";

const TOO_MANY_REQUESTS = 429;
const FIRST_SERVER_ERROR = 500;
const LAST_SERVER_ERROR = 599;

export interface TransientIntegrationErrorOptions {
  readonly cause?: unknown;
  /** HTTP status the provider answered, when there was an answer. */
  readonly upstreamStatus?: number;
}

/**
 * A failure of an external provider that may pass if tried again: `5xx`,
 * `429`, timeout or network failure (ADR-0005, rule 3). Only this error (and
 * the timeout of the policy itself) is retried and counts for the circuit
 * breaker: an adapter maps every other provider error (`4xx` of business) to
 * a typed error of its contract.
 *
 * It is an infra exception, not a `DomainError`: with the retries exhausted it
 * reaches the HTTP filter as `503 COMMON.SERVICE_UNAVAILABLE` (ADR-0035).
 */
export class TransientIntegrationError extends Error {
  readonly failure: TransientIntegrationFailure;
  readonly upstreamStatus: number | undefined;

  constructor(
    failure: TransientIntegrationFailure,
    message: string,
    options: TransientIntegrationErrorOptions = {}
  ) {
    super(message, { cause: options.cause });
    this.name = "TransientIntegrationError";
    this.failure = failure;
    this.upstreamStatus = options.upstreamStatus;
  }

  /** `true` for the HTTP statuses that are worth retrying: `429` and `5xx`. */
  static isTransientStatus(status: number): boolean {
    return (
      status === TOO_MANY_REQUESTS ||
      (status >= FIRST_SERVER_ERROR && status <= LAST_SERVER_ERROR)
    );
  }

  /**
   * The provider answered `429` or `5xx`. Throws `RangeError` for any other
   * status: check it with `isTransientStatus` first.
   */
  static fromHttpStatus(
    status: number,
    options: Omit<TransientIntegrationErrorOptions, "upstreamStatus"> = {}
  ): TransientIntegrationError {
    if (!TransientIntegrationError.isTransientStatus(status)) {
      throw new RangeError(`HTTP status ${status} is not transient.`);
    }
    return new TransientIntegrationError(
      status === TOO_MANY_REQUESTS ? "rate_limited" : "server_error",
      `The provider answered HTTP ${status}.`,
      { ...options, upstreamStatus: status }
    );
  }

  /** The provider (or the SDK's own timeout) did not answer in time. */
  static timeout(cause?: unknown): TransientIntegrationError {
    return new TransientIntegrationError(
      "timeout",
      "The provider did not answer in time.",
      { cause }
    );
  }

  /** Connection refused, reset, DNS failure... */
  static network(cause?: unknown): TransientIntegrationError {
    return new TransientIntegrationError(
      "network",
      "The provider could not be reached.",
      { cause }
    );
  }
}
