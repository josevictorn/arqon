import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HealthCheckTimeoutError, runWithTimeout } from "./run-with-timeout";

describe("runWithTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves when the work resolves in time and clears the timer", async () => {
    await expect(runWithTimeout(async () => undefined, 100)).resolves.toBe(
      undefined
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with the work's own error and clears the timer", async () => {
    const error = new Error("ECONNREFUSED 10.0.0.1:5432");

    await expect(runWithTimeout(() => Promise.reject(error), 100)).rejects.toBe(
      error
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it("turns a synchronous throw into a rejection", async () => {
    const error = new Error("sync");
    const work = (): Promise<void> => {
      throw error;
    };

    await expect(runWithTimeout(work, 100)).rejects.toBe(error);
  });

  it("rejects with HealthCheckTimeoutError when the work outlives the timeout", async () => {
    const result = runWithTimeout(
      () => new Promise<void>(() => undefined),
      100
    );
    const assertion = expect(result).rejects.toBeInstanceOf(
      HealthCheckTimeoutError
    );

    await vi.advanceTimersByTimeAsync(100);

    await assertion;
  });

  it("swallows the late rejection of abandoned work (no unhandled rejection)", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const result = runWithTimeout(
        () =>
          new Promise<void>((_resolve, reject) => {
            setTimeout(() => reject(new Error("late")), 500);
          }),
        100
      );
      const assertion = expect(result).rejects.toBeInstanceOf(
        HealthCheckTimeoutError
      );
      await vi.advanceTimersByTimeAsync(100);
      await assertion;

      await vi.advanceTimersByTimeAsync(400);
      vi.useRealTimers();
      await new Promise((resolve) => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });
});
