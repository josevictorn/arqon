import { AsyncLocalStorage } from "node:async_hooks";
import {
  BrokenCircuitError,
  BulkheadRejectedError,
  bulkhead,
  CircuitState,
  ConsecutiveBreaker,
  circuitBreaker,
  ExponentialBackoff,
  type FailureReason,
  fullJitterGenerator,
  handleType,
  type IPolicy,
  retry,
  TaskCancelledError,
  TimeoutStrategy,
  timeout,
  wrap,
} from "cockatiel";
import type pino from "pino";
import { IntegrationUnavailableError } from "./integration-unavailable.error";
import {
  CIRCUIT_STATE_VALUE,
  type CircuitStateValue,
  type ResilienceMetrics,
} from "./resilience.metrics";
import type { ResilienceOptions } from "./resilience-options";
import { TransientIntegrationError } from "./transient-integration.error";

/** `event` of the boundary log lines (ADR-0013 §1.3). */
export const RESILIENCE_EVENTS = {
  circuitClosed: "resilience.circuit_breaker.closed",
  circuitHalfOpen: "resilience.circuit_breaker.half_open",
  circuitOpened: "resilience.circuit_breaker.opened",
  retryScheduled: "resilience.retry.scheduled",
  timeout: "resilience.timeout",
} as const;

/** The work protected by the policy: pass `signal` on to the HTTP client/SDK. */
export type ResilientWork<T> = (signal: AbortSignal) => Promise<T>;

/** One call through the policy, seen by the listeners via `AsyncLocalStorage`. */
interface ResilienceCall {
  attempt: number;
  readonly operation: string;
  readonly startedAt: number;
}

const MS_PER_SECOND = 1000;

const stateValueOf = (state: CircuitState): CircuitStateValue => {
  switch (state) {
    case CircuitState.Closed:
      return CIRCUIT_STATE_VALUE.closed;
    case CircuitState.HalfOpen:
      return CIRCUIT_STATE_VALUE.halfOpen;
    default:
      return CIRCUIT_STATE_VALUE.open;
  }
};

const errorOf = (reason: FailureReason<unknown> | { isolated: true }) =>
  "error" in reason ? reason.error : undefined;

const errorNameOf = (error: unknown): string | undefined =>
  error instanceof Error ? error.name : undefined;

/**
 * The resilience policy of one integration (`payment.stripe`), shared by all
 * of its methods: `wrap(bulkhead, breaker, retry, timeout)`, in this order
 * (ADR-0005, rule 2).
 *
 * - Only `TransientIntegrationError` and the timeout of an attempt are
 *   retried and count for the breaker (rule 3). Any other error goes straight
 *   to the caller and, for the breaker, is a success.
 * - The breaker sits **outside** the retry, so it counts **one** failure per
 *   call, after its retries: 5 failed calls in a row (each with its 4
 *   attempts) open the circuit, not 5 attempts.
 * - The timeout aborts the `signal` given to the work; the work must pass it
 *   on to the HTTP client/SDK, or the request keeps running after the timeout.
 * - Circuit open, bulkhead full and the timeout of the last attempt reach the
 *   caller as `IntegrationUnavailableError`, never as an error of `cockatiel`.
 *
 * Logs only on transitions and anomalies (ADR-0013 §1.3); a call that
 * succeeds logs nothing.
 */
export class ResiliencePolicy {
  private readonly breaker;
  private readonly metrics: ResilienceMetrics;
  private readonly calls = new AsyncLocalStorage<ResilienceCall>();
  private openedAt: number | undefined;
  private readonly pipeline: IPolicy;

  constructor(
    readonly integration: string,
    readonly options: ResilienceOptions,
    private readonly logger: pino.Logger,
    metrics: ResilienceMetrics
  ) {
    this.metrics = metrics;
    const transient = handleType(TransientIntegrationError).orType(
      TaskCancelledError
    );
    const bulkheadPolicy = bulkhead(
      options.bulkhead.maxConcurrent,
      options.bulkhead.maxQueued
    );
    this.breaker = circuitBreaker(transient, {
      breaker: new ConsecutiveBreaker(
        options.circuitBreaker.consecutiveFailures
      ),
      halfOpenAfter: options.circuitBreaker.halfOpenAfterMs,
    });
    const retryPolicy = retry(transient, {
      backoff: new ExponentialBackoff({
        exponent: 2,
        generator: fullJitterGenerator,
        initialDelay: options.retry.initialDelayMs,
        maxDelay: options.retry.maxDelayMs,
      }),
      maxAttempts: options.retry.maxRetries,
    });
    const timeoutPolicy = timeout(
      options.timeoutMs,
      TimeoutStrategy.Aggressive
    );
    this.pipeline = wrap(
      bulkheadPolicy,
      this.breaker,
      retryPolicy,
      timeoutPolicy
    );

    metrics.register(integration);
    this.breaker.onStateChange((state) => {
      metrics.setCircuitState(integration, stateValueOf(state));
    });
    this.breaker.onBreak((reason) => {
      this.openedAt = Date.now();
      this.logger.error(
        {
          ...this.callFields(),
          err: errorOf(reason),
          event: RESILIENCE_EVENTS.circuitOpened,
        },
        `Circuit of ${integration} opened`
      );
    });
    this.breaker.onHalfOpen(() => {
      this.logger.warn(
        { ...this.callFields(), event: RESILIENCE_EVENTS.circuitHalfOpen },
        `Circuit of ${integration} half-open`
      );
    });
    this.breaker.onReset(() => {
      this.openedAt = undefined;
      this.logger.info(
        { ...this.callFields(), event: RESILIENCE_EVENTS.circuitClosed },
        `Circuit of ${integration} closed`
      );
    });
    retryPolicy.onRetry((event) => {
      metrics.recordRetry(integration);
      this.logger.warn(
        {
          ...this.callFields(),
          attempt: event.attempt,
          delayMs: event.delay,
          errorName: errorNameOf(errorOf(event)),
          event: RESILIENCE_EVENTS.retryScheduled,
        },
        `Retry ${event.attempt} of ${integration} in ${event.delay} ms`
      );
    });
    bulkheadPolicy.onReject(() => {
      metrics.recordBulkheadRejection(integration);
    });
  }

  /** State of the shared circuit. */
  get circuitState(): CircuitState {
    return this.breaker.state;
  }

  /**
   * Runs `work` through the policy. `operation` (the method name) only goes
   * to the log lines.
   */
  async execute<T>(operation: string, work: ResilientWork<T>): Promise<T> {
    const call: ResilienceCall = {
      attempt: 0,
      operation,
      startedAt: Date.now(),
    };
    try {
      return await this.calls.run(call, () =>
        this.pipeline.execute(({ signal }) => this.attempt(call, work, signal))
      );
    } catch (error) {
      throw this.toCallerError(error);
    }
  }

  /**
   * One attempt. Only the timeout aborts the signal of a running attempt, so
   * an abort before the work settles is a timeout. Listened to here, not via
   * `onTimeout`: the timer callback of `cockatiel` may run outside the
   * `AsyncLocalStorage` of the call.
   */
  private async attempt<T>(
    call: ResilienceCall,
    work: ResilientWork<T>,
    signal: AbortSignal
  ): Promise<T> {
    call.attempt += 1;
    const { attempt } = call;
    const onTimeout = () => {
      this.metrics.recordTimeout(this.integration);
      this.logger.warn(
        {
          attempt,
          durationMs: Date.now() - call.startedAt,
          event: RESILIENCE_EVENTS.timeout,
          integration: this.integration,
          operation: call.operation,
          timeoutMs: this.options.timeoutMs,
        },
        `Attempt against ${this.integration} timed out`
      );
    };
    signal.addEventListener("abort", onTimeout, { once: true });
    try {
      return await work(signal);
    } finally {
      signal.removeEventListener("abort", onTimeout);
    }
  }

  private callFields() {
    const call = this.calls.getStore();
    return {
      attempt: call?.attempt ?? null,
      durationMs: call === undefined ? null : Date.now() - call.startedAt,
      integration: this.integration,
      operation: call?.operation ?? null,
    };
  }

  private toCallerError(error: unknown): unknown {
    if (error instanceof BrokenCircuitError) {
      return new IntegrationUnavailableError({
        cause: error,
        integration: this.integration,
        reason: "circuit_open",
        retryAfterSeconds: this.retryAfterSeconds(),
      });
    }
    if (error instanceof BulkheadRejectedError) {
      return new IntegrationUnavailableError({
        cause: error,
        integration: this.integration,
        reason: "bulkhead_full",
      });
    }
    if (error instanceof TaskCancelledError) {
      return new IntegrationUnavailableError({
        cause: error,
        integration: this.integration,
        reason: "timeout",
      });
    }
    return error;
  }

  /** Whole seconds (≥ 1) until the open circuit lets a probe call through. */
  private retryAfterSeconds(): number | undefined {
    if (this.openedAt === undefined) {
      return undefined;
    }
    const remainingMs =
      this.openedAt + this.options.circuitBreaker.halfOpenAfterMs - Date.now();
    return Math.max(1, Math.ceil(remainingMs / MS_PER_SECOND));
  }
}
