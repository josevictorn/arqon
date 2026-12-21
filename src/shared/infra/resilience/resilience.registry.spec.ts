import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvService } from "@/shared/infra/config/env.service";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import { IntegrationUnavailableError } from "./integration-unavailable.error";
import {
  RESILIENCE_METRIC_NAMES,
  ResilienceMetrics,
} from "./resilience.metrics";
import {
  ConflictingResilienceOptionsError,
  ResilienceRegistry,
} from "./resilience.registry";
import { InvalidIntegrationKeyError } from "./resilience-options";
import { RESILIENCE_EVENTS } from "./resilience-policy";
import { TransientIntegrationError } from "./transient-integration.error";

type LogLine = Record<string, unknown>;

const PINO_LEVEL = { error: 50, info: 30, warn: 40 } as const;
const env = { get: () => "acme" } as unknown as EnvService;

const setup = () => {
  const lines: LogLine[] = [];
  const logger = pino(
    { level: "debug" },
    {
      write: (chunk: string) => {
        lines.push(JSON.parse(chunk) as LogLine);
      },
    }
  );
  const metrics = new MetricsRegistry(env);
  const registry = new ResilienceRegistry(
    new ResilienceMetrics(metrics),
    logger
  );
  return { lines, metrics, registry };
};

/** Value of one series of the app registry, e.g. `metricValue(m, "resilience_retries_total", "x.y")`. */
const metricValue = async (
  metrics: MetricsRegistry,
  name: string,
  integration: string
): Promise<number | undefined> => {
  const prefix = `acme_${name}{integration="${integration}"} `;
  const line = (await metrics.metrics())
    .split("\n")
    .find((candidate) => candidate.startsWith(prefix));
  return line === undefined ? undefined : Number(line.slice(prefix.length));
};

type Outcome<T> = { error: unknown } | { value: T };

/** Runs every pending timer (retry delays, timeouts) and returns how `promise` ended. */
const settle = async <T>(promise: Promise<T>): Promise<Outcome<T>> => {
  const outcome = promise.then(
    (value): Outcome<T> => ({ value }),
    (error: unknown): Outcome<T> => ({ error })
  );
  await vi.runAllTimersAsync();
  return outcome;
};

const errorOf = <T>(outcome: Outcome<T>): unknown => {
  if (!("error" in outcome)) {
    throw new Error("Expected the call to fail.");
  }
  return outcome.error;
};

/** `times` calls, each one after the previous ended: the breaker counts in order. */
const inSequence = async <T>(
  times: number,
  call: () => Promise<T>
): Promise<T[]> => {
  const results: T[] = [];
  for (let index = 0; index < times; index += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each call must end before the next one, so the breaker sees them in order.
    results.push(await call());
  }
  return results;
};

const failing = () =>
  vi.fn((_signal: AbortSignal) =>
    Promise.reject(TransientIntegrationError.fromHttpStatus(503))
  );

const eventsOf = (lines: LogLine[], event: string) =>
  lines.filter((line) => line.event === event);

describe("ResilienceRegistry", () => {
  let context: ReturnType<typeof setup>;

  beforeEach(() => {
    context = setup();
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("get", () => {
    it("keeps one policy per integration", () => {
      const { registry } = context;

      expect(registry.get("x.y")).toBe(registry.get("x.y"));
      expect(registry.get("x.y")).not.toBe(registry.get("x.z"));
    });

    it("applies overrides over the §6.2 defaults", () => {
      const policy = context.registry.get("x.y", {
        circuitBreaker: { consecutiveFailures: 2 },
        timeoutMs: 100,
      });

      expect(policy.options).toEqual({
        bulkhead: { maxConcurrent: 20, maxQueued: 0 },
        circuitBreaker: { consecutiveFailures: 2, halfOpenAfterMs: 30_000 },
        retry: { initialDelayMs: 500, maxDelayMs: 2000, maxRetries: 3 },
        timeoutMs: 100,
      });
    });

    it("refuses the same integration with other overrides", () => {
      const { registry } = context;
      registry.get("x.y", { timeoutMs: 100 });

      expect(registry.get("x.y", { timeoutMs: 100 })).toBeDefined();
      expect(() => registry.get("x.y")).toThrow(
        ConflictingResilienceOptionsError
      );
    });

    it.each(["stripe", "Payment.Stripe", "payment.stripe.eu", "payment."])(
      "refuses the key %j (not <domain>.<provider>)",
      (integration) => {
        expect(() => context.registry.get(integration)).toThrow(
          InvalidIntegrationKeyError
        );
      }
    );

    it("starts the metrics of the integration at closed and 0", async () => {
      const { metrics, registry } = context;
      registry.get("x.y");

      expect(
        await metricValue(metrics, RESILIENCE_METRIC_NAMES.circuitState, "x.y")
      ).toBe(0);
      expect(
        await metricValue(metrics, RESILIENCE_METRIC_NAMES.retries, "x.y")
      ).toBe(0);
    });
  });

  describe("success", () => {
    it("returns the result and logs nothing", async () => {
      const { lines, registry } = context;

      const outcome = await settle(
        registry.execute("x.y", "charge", () => Promise.resolve(42))
      );

      expect(outcome).toEqual({ value: 42 });
      expect(lines).toEqual([]);
    });

    it("gives the work an AbortSignal that is not aborted", async () => {
      let received: AbortSignal | undefined;

      await settle(
        context.registry.execute("x.y", "charge", (signal) => {
          received = signal;
          return Promise.resolve();
        })
      );

      expect(received).toBeInstanceOf(AbortSignal);
    });
  });

  describe("circuit breaker", () => {
    const openCircuit = async (work = failing()) => {
      const outcomes = await inSequence(5, () =>
        settle(context.registry.execute("x.y", "charge", work))
      );
      for (const outcome of outcomes) {
        expect(errorOf(outcome)).toBeInstanceOf(TransientIntegrationError);
      }
      return work;
    };

    it("opens after 5 failed calls in a row, each one after its 3 retries", async () => {
      const { metrics, registry } = context;
      const work = failing();

      await inSequence(4, () =>
        settle(registry.execute("x.y", "charge", work))
      );
      expect(registry.get("x.y").circuitState).toBe(0);
      await settle(registry.execute("x.y", "charge", work));

      expect(work).toHaveBeenCalledTimes(20);
      expect(registry.get("x.y").circuitState).toBe(1);
      expect(
        await metricValue(metrics, RESILIENCE_METRIC_NAMES.circuitState, "x.y")
      ).toBe(1);
    });

    it("fails the next call at once, without running the work, with Retry-After", async () => {
      const { registry } = context;
      await openCircuit();
      const work = vi.fn(() => Promise.resolve("ok"));
      vi.advanceTimersByTime(10_000);

      const error = errorOf(
        await settle(registry.execute("x.y", "refund", work))
      );

      expect(work).not.toHaveBeenCalled();
      expect(error).toBeInstanceOf(IntegrationUnavailableError);
      expect(error).toMatchObject({
        integration: "x.y",
        reason: "circuit_open",
        retryAfterSeconds: 20,
      });
    });

    it("goes half-open after 30 s and closes on one success", async () => {
      const { lines, metrics, registry } = context;
      await openCircuit();
      vi.advanceTimersByTime(29_999);
      const stillOpen = await settle(
        registry.execute("x.y", "charge", () => Promise.resolve("early"))
      );
      expect(errorOf(stillOpen)).toBeInstanceOf(IntegrationUnavailableError);
      vi.advanceTimersByTime(1);

      const outcome = await settle(
        registry.execute("x.y", "charge", () => Promise.resolve("ok"))
      );

      expect(outcome).toEqual({ value: "ok" });
      expect(registry.get("x.y").circuitState).toBe(0);
      expect(
        await metricValue(metrics, RESILIENCE_METRIC_NAMES.circuitState, "x.y")
      ).toBe(0);
      expect(eventsOf(lines, RESILIENCE_EVENTS.circuitHalfOpen)).toEqual([
        expect.objectContaining({
          integration: "x.y",
          level: PINO_LEVEL.warn,
          operation: "charge",
        }),
      ]);
      expect(eventsOf(lines, RESILIENCE_EVENTS.circuitClosed)).toEqual([
        expect.objectContaining({ integration: "x.y", level: PINO_LEVEL.info }),
      ]);
    });

    it("opens again when the half-open probe fails", async () => {
      const { registry } = context;
      await openCircuit();
      vi.advanceTimersByTime(30_000);

      await settle(registry.execute("x.y", "charge", failing()));

      expect(registry.get("x.y").circuitState).toBe(1);
    });

    it("logs the opening once, as error, with the call fields and the cause", async () => {
      const { lines } = context;
      await openCircuit();

      const opened = eventsOf(lines, RESILIENCE_EVENTS.circuitOpened);

      expect(opened).toEqual([
        expect.objectContaining({
          attempt: 4,
          durationMs: expect.any(Number),
          err: expect.objectContaining({ type: "TransientIntegrationError" }),
          integration: "x.y",
          level: PINO_LEVEL.error,
          operation: "charge",
        }),
      ]);
    });

    it("does not count nor retry an error that is not transient", async () => {
      const { lines, registry } = context;
      const businessError = new Error("card declined");
      const work = vi.fn(() => Promise.reject(businessError));

      const outcomes = await inSequence(10, () =>
        settle(registry.execute("x.y", "charge", work))
      );
      for (const outcome of outcomes) {
        expect(errorOf(outcome)).toBe(businessError);
      }

      expect(work).toHaveBeenCalledTimes(10);
      expect(registry.get("x.y").circuitState).toBe(0);
      expect(lines).toEqual([]);
    });

    it("shares the circuit per integration only", async () => {
      const { registry } = context;
      await openCircuit();

      const other = await settle(
        registry.execute("x.z", "charge", () => Promise.resolve("ok"))
      );

      expect(other).toEqual({ value: "ok" });
    });
  });

  describe("retry", () => {
    it("retries 3 times with full jitter within [0, 500], [0, 1000] and [0, 2000] ms", async () => {
      const { lines, metrics, registry } = context;
      vi.mocked(Math.random).mockReturnValue(0.999_999);
      const work = failing();

      await settle(registry.execute("x.y", "charge", work));

      const retries = eventsOf(lines, RESILIENCE_EVENTS.retryScheduled);
      expect(work).toHaveBeenCalledTimes(4);
      expect(retries.map((line) => line.attempt)).toEqual([1, 2, 3]);
      expect(retries.map((line) => line.delayMs)).toEqual([499, 999, 1999]);
      expect(retries).toEqual(
        Array.from({ length: 3 }, () =>
          expect.objectContaining({
            errorName: "TransientIntegrationError",
            integration: "x.y",
            level: PINO_LEVEL.warn,
            operation: "charge",
          })
        )
      );
      expect(
        await metricValue(metrics, RESILIENCE_METRIC_NAMES.retries, "x.y")
      ).toBe(3);
    });

    it("draws each delay from 0 up to the cap", async () => {
      const { lines, registry } = context;
      vi.mocked(Math.random).mockReturnValue(0);

      await settle(registry.execute("x.y", "charge", failing()));

      expect(
        eventsOf(lines, RESILIENCE_EVENTS.retryScheduled).map(
          (line) => line.delayMs
        )
      ).toEqual([0, 0, 0]);
    });

    it("waits the delay before the next attempt", async () => {
      const { registry } = context;
      vi.mocked(Math.random).mockReturnValue(0.5);
      const work = failing();

      const pending = registry.execute("x.y", "charge", work);
      await vi.advanceTimersByTimeAsync(249);
      expect(work).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(work).toHaveBeenCalledTimes(2);

      await settle(pending);
    });
  });

  describe("timeout", () => {
    const hanging = () => {
      const signals: AbortSignal[] = [];
      const work = vi.fn((signal: AbortSignal) => {
        signals.push(signal);
        return new Promise<never>(() => undefined);
      });
      return { signals, work };
    };

    it("cancels an attempt over 5000 ms, aborts its signal and retries it", async () => {
      const { lines, metrics, registry } = context;
      const { signals, work: hang } = hanging();
      const work = vi.fn((signal: AbortSignal) =>
        work.mock.calls.length === 1 ? hang(signal) : Promise.resolve("late ok")
      );

      const pending = registry.execute("x.y", "charge", work);
      await vi.advanceTimersByTimeAsync(4999);
      expect(signals[0]?.aborted).toBe(false);
      const outcome = await settle(pending);

      expect(outcome).toEqual({ value: "late ok" });
      expect(signals[0]?.aborted).toBe(true);
      expect(eventsOf(lines, RESILIENCE_EVENTS.timeout)).toEqual([
        expect.objectContaining({
          attempt: 1,
          durationMs: 5000,
          integration: "x.y",
          level: PINO_LEVEL.warn,
          operation: "charge",
          timeoutMs: 5000,
        }),
      ]);
      expect(
        await metricValue(metrics, RESILIENCE_METRIC_NAMES.timeouts, "x.y")
      ).toBe(1);
    });

    it("fails as unavailable (timeout) when every attempt times out, and counts for the breaker", async () => {
      const { registry } = context;
      const { work } = hanging();

      const outcomes = await inSequence(5, () =>
        settle(registry.execute("x.y", "charge", work))
      );
      for (const outcome of outcomes) {
        expect(errorOf(outcome)).toMatchObject({
          integration: "x.y",
          reason: "timeout",
        });
      }

      expect(work).toHaveBeenCalledTimes(20);
      expect(registry.get("x.y").circuitState).toBe(1);
    });
  });

  describe("bulkhead", () => {
    it("rejects the 21st concurrent call with no queue and counts it", async () => {
      const { metrics, registry } = context;
      const releases: Array<() => void> = [];
      const work = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releases.push(resolve);
          })
      );
      const running = Array.from({ length: 20 }, () =>
        registry.execute("x.y", "charge", work)
      );
      await vi.advanceTimersByTimeAsync(0);

      // No timer runs here: the 20 calls in flight must not time out.
      const rejected = await registry
        .execute("x.y", "charge", work)
        .catch((error: unknown) => error);

      expect(rejected).toBeInstanceOf(IntegrationUnavailableError);
      expect(rejected).toMatchObject({ reason: "bulkhead_full" });
      expect(work).toHaveBeenCalledTimes(20);
      expect(
        await metricValue(
          metrics,
          RESILIENCE_METRIC_NAMES.bulkheadRejections,
          "x.y"
        )
      ).toBe(1);
      for (const release of releases) {
        release();
      }
      await Promise.all(running);
    });
  });
});
