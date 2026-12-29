import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * `vi.useFakeTimers()` must leave `process.hrtime` and `performance` real
 * (`fakeTimers.toFake` in vitest.config.mts). A faked `hrtime` makes the event
 * loop utilization interval of `collectDefaultMetrics` (one per
 * `MetricsRegistry`) call `observe` ~uptime/100ms times once the clock is
 * restored, and `pnpm test:cov` spins for minutes after the last test.
 */
describe("fake timers (vitest.config.mts)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fakes timers and Date", () => {
    const realSetTimeout = globalThis.setTimeout;
    vi.useFakeTimers({ now: 0 });

    expect(globalThis.setTimeout).not.toBe(realSetTimeout);
    expect(Date.now()).toBe(0);
  });

  it("never fakes process.hrtime nor performance", () => {
    const realHrtime = process.hrtime;
    const realBigint = process.hrtime.bigint;
    const realPerformanceNow = performance.now;
    const realElu = performance.eventLoopUtilization;
    vi.useFakeTimers();

    expect(process.hrtime).toBe(realHrtime);
    expect(process.hrtime.bigint).toBe(realBigint);
    expect(performance.now).toBe(realPerformanceNow);
    expect(performance.eventLoopUtilization).toBe(realElu);
  });
});
