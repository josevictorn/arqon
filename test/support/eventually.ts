import { vi } from "vitest";

export interface EventuallyOptions {
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
}

/**
 * Repeats `assertion` until it passes, or rejects with its last error. Only
 * for what runs in the background (the real `LISTEN`); after
 * `drainEventDeliveries`, assert directly. The default timeout is below the 5 s
 * of a Vitest test, so that the error shown is the one of the assertion.
 */
export const eventually = <T>(
  assertion: () => Promise<T> | T,
  { intervalMs = 25, timeoutMs = 4000 }: EventuallyOptions = {}
): Promise<T> =>
  vi.waitFor(assertion, { interval: intervalMs, timeout: timeoutMs });
