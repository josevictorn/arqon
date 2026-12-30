/** Bounds of the wait before the next attempt (ADR-0039, item 5). */
export const MIN_BACKOFF_MS = 2000;
export const MAX_BACKOFF_MS = 600_000;

/** Upper bound of the wait after failure number `attempts` (1 = the first). */
export const backoffCeilingMs = (attempts: number): number =>
  Math.min(MIN_BACKOFF_MS * 2 ** Math.max(attempts, 1), MAX_BACKOFF_MS);

/** Bounds of the wait before the listener connects again. */
export const MIN_RECONNECT_MS = 1000;
export const MAX_RECONNECT_MS = 30_000;

/** A random point in the upper half of `[0, ceiling]` ("equal jitter"). */
const withJitter = (ceiling: number): number => {
  const half = ceiling / 2;
  return Math.round(half + Math.random() * half);
};

/**
 * Exponential backoff with "equal jitter": a random point in the upper half of
 * `[0, ceiling]`, i.e. 2–4 s, 4–8 s, 8–16 s… up to 5–10 min. Every wait is
 * jittered and none leaves `[MIN_BACKOFF_MS, MAX_BACKOFF_MS]`.
 */
export const backoffMs = (attempts: number): number =>
  withJitter(backoffCeilingMs(attempts));

/** Same shape for connection failure number `failures`: 1–2 s up to 15–30 s. */
export const reconnectMs = (failures: number): number =>
  withJitter(Math.min(MIN_RECONNECT_MS * 2 ** failures, MAX_RECONNECT_MS));
