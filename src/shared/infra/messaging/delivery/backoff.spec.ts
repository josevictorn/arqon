import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backoffCeilingMs,
  backoffMs,
  MAX_BACKOFF_MS,
  MAX_RECONNECT_MS,
  MIN_BACKOFF_MS,
  MIN_RECONNECT_MS,
  reconnectMs,
} from "./backoff";

const ATTEMPTS = Array.from({ length: 50 }, (_, index) => index + 1);
const ALMOST_ONE = 0.999_999;

describe("backoffMs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("doubles the ceiling on each failure until the maximum", () => {
    expect([1, 2, 3, 8, 9, 10].map(backoffCeilingMs)).toEqual([
      4000,
      8000,
      16_000,
      512_000,
      MAX_BACKOFF_MS,
      MAX_BACKOFF_MS,
    ]);
  });

  it.each(ATTEMPTS)("keeps the jitter of attempt %i in range", (attempts) => {
    const ceiling = backoffCeilingMs(attempts);
    const random = vi.spyOn(Math, "random");

    random.mockReturnValue(0);
    expect(backoffMs(attempts)).toBe(ceiling / 2);
    expect(backoffMs(attempts)).toBeGreaterThanOrEqual(MIN_BACKOFF_MS);

    random.mockReturnValue(0.5);
    expect(backoffMs(attempts)).toBe(ceiling * 0.75);

    random.mockReturnValue(ALMOST_ONE);
    expect(backoffMs(attempts)).toBeLessThanOrEqual(ceiling);
    expect(backoffMs(attempts)).toBeLessThanOrEqual(MAX_BACKOFF_MS);
  });
});

describe("reconnectMs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("grows from 1 s to at most 30 s", () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    expect([1, 2, 3, 50].map(reconnectMs)).toEqual([
      MIN_RECONNECT_MS,
      2000,
      4000,
      MAX_RECONNECT_MS / 2,
    ]);

    random.mockReturnValue(ALMOST_ONE);
    expect(reconnectMs(50)).toBe(MAX_RECONNECT_MS);
  });
});
