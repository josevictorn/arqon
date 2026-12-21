/**
 * Settings of the policy of one integration (05-integrations-resilience.md
 * §6.2). The order of the pipeline is fixed: Bulkhead → Circuit Breaker →
 * Retry → Timeout (ADR-0005, rule 2).
 */
export interface ResilienceOptions {
  readonly bulkhead: {
    /** Calls running at once against the provider. */
    readonly maxConcurrent: number;
    /** Calls waiting for a slot; `0` = reject at once. */
    readonly maxQueued: number;
  };
  readonly circuitBreaker: {
    /** Failed calls in a row (each one after its retries) that open the circuit. */
    readonly consecutiveFailures: number;
    /** How long the circuit stays open before letting one probe call through. */
    readonly halfOpenAfterMs: number;
  };
  readonly retry: {
    /** Delay cap of the first retry; doubles per retry, with full jitter. */
    readonly initialDelayMs: number;
    readonly maxDelayMs: number;
    /** Retries after the first attempt (so `maxRetries + 1` attempts). */
    readonly maxRetries: number;
  };
  /** Limit of one attempt, not of the whole call. */
  readonly timeoutMs: number;
}

/** Per-integration overrides: any field of any group. */
export type ResilienceOverrides = {
  readonly [Group in keyof ResilienceOptions]?: ResilienceOptions[Group] extends object
    ? Partial<ResilienceOptions[Group]>
    : ResilienceOptions[Group];
};

/** §6.2: 20 concurrent; 5 failures → open 30 s; 3 retries 500 ms/1 s/2 s; 5 s per attempt. */
export const DEFAULT_RESILIENCE_OPTIONS: ResilienceOptions = Object.freeze({
  bulkhead: Object.freeze({ maxConcurrent: 20, maxQueued: 0 }),
  circuitBreaker: Object.freeze({
    consecutiveFailures: 5,
    halfOpenAfterMs: 30_000,
  }),
  retry: Object.freeze({
    initialDelayMs: 500,
    maxDelayMs: 2000,
    maxRetries: 3,
  }),
  timeoutMs: 5000,
});

export const resolveResilienceOptions = (
  overrides: ResilienceOverrides = {}
): ResilienceOptions => ({
  bulkhead: { ...DEFAULT_RESILIENCE_OPTIONS.bulkhead, ...overrides.bulkhead },
  circuitBreaker: {
    ...DEFAULT_RESILIENCE_OPTIONS.circuitBreaker,
    ...overrides.circuitBreaker,
  },
  retry: { ...DEFAULT_RESILIENCE_OPTIONS.retry, ...overrides.retry },
  timeoutMs: overrides.timeoutMs ?? DEFAULT_RESILIENCE_OPTIONS.timeoutMs,
});

/** Same settings, field by field (the shape is fixed and flat per group). */
export const sameResilienceOptions = (
  a: ResilienceOptions,
  b: ResilienceOptions
): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `<domain>.<provider>`, e.g. `payment.stripe`: also the metric label. */
const INTEGRATION_KEY = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/u;

export class InvalidIntegrationKeyError extends Error {
  constructor(integration: string) {
    super(
      `Integration key "${integration}" must be "<domain>.<provider>" in lowercase (e.g. "payment.stripe").`
    );
    this.name = "InvalidIntegrationKeyError";
  }
}

export const assertIntegrationKey = (integration: string): void => {
  if (!INTEGRATION_KEY.test(integration)) {
    throw new InvalidIntegrationKeyError(integration);
  }
};
