import { describe, expect, it, vi } from "vitest";
import { createPinoLogger } from "./pino-options";
import {
  type ClosableApp,
  LIFECYCLE_EVENTS,
  logBootstrapCompleted,
  logBootstrapFailed,
  registerGracefulShutdown,
  type ShutdownSignal,
  type SignalTarget,
} from "./process-lifecycle";

const setup = () => {
  const lines: Record<string, unknown>[] = [];
  const logger = createPinoLogger(
    { LOG_LEVEL: "info", NODE_ENV: "test", OTEL_SERVICE_NAME: "svc" },
    { write: (line: string) => lines.push(JSON.parse(line)) }
  );
  const listeners = new Map<ShutdownSignal, () => void>();
  const target = {
    kill: vi.fn(),
    once: vi.fn((signal: ShutdownSignal, listener: () => void) => {
      listeners.set(signal, listener);
    }),
    pid: 4242,
  } satisfies SignalTarget;
  return { lines, listeners, logger, target };
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("process lifecycle logs", () => {
  it("logs app.bootstrap.completed with port and NODE_ENV", () => {
    const { lines, logger } = setup();

    logBootstrapCompleted(logger, { nodeEnv: "production", port: 3000 });

    expect(lines[0]).toMatchObject({
      event: LIFECYCLE_EVENTS.bootstrapCompleted,
      level: "info",
      nodeEnv: "production",
      port: 3000,
    });
  });

  it("logs a boot failure as fatal with err, wrapping non-Errors", () => {
    const { lines, logger } = setup();

    logBootstrapFailed(logger, new Error("mongo down"));
    logBootstrapFailed(logger, "plain");

    expect(lines).toEqual([
      expect.objectContaining({
        err: expect.objectContaining({ message: "mongo down" }),
        event: LIFECYCLE_EVENTS.bootstrapFailed,
        level: "fatal",
      }),
      expect.objectContaining({
        err: expect.objectContaining({ message: "plain" }),
      }),
    ]);
  });

  it("logs initiated before closing, completed after, then re-raises the signal once", async () => {
    const { lines, listeners, logger, target } = setup();
    const order: string[] = [];
    const app: ClosableApp = {
      close: vi.fn(() => {
        order.push(`close after ${String(lines.at(-1)?.event)}`);
        return Promise.resolve();
      }),
    };

    registerGracefulShutdown(app, logger, target);
    listeners.get("SIGTERM")?.();
    listeners.get("SIGINT")?.();
    await settle();

    expect(order).toEqual([
      `close after ${LIFECYCLE_EVENTS.shutdownInitiated}`,
    ]);
    expect(app.close).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([
      expect.objectContaining({
        event: LIFECYCLE_EVENTS.shutdownInitiated,
        signal: "SIGTERM",
      }),
      expect.objectContaining({
        event: LIFECYCLE_EVENTS.shutdownCompleted,
        signal: "SIGTERM",
      }),
    ]);
    expect(target.kill).toHaveBeenCalledWith(4242, "SIGTERM");
  });

  it("logs a failed close as error and sets exit code 1", async () => {
    const { lines, listeners, logger, target } = setup();
    const setExitCode = vi.fn();

    registerGracefulShutdown(
      { close: () => Promise.reject(new Error("stuck")) },
      logger,
      target,
      setExitCode
    );
    listeners.get("SIGINT")?.();
    await settle();

    expect(lines.at(-1)).toMatchObject({
      event: LIFECYCLE_EVENTS.shutdownFailed,
      level: "error",
      signal: "SIGINT",
    });
    expect(setExitCode).toHaveBeenCalledWith(1);
    expect(target.kill).not.toHaveBeenCalled();
  });
});
