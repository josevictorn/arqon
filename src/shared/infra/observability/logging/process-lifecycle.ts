import { setTimeout as sleep } from "node:timers/promises";
import type pino from "pino";

/** Lifecycle events of the process (ADR-0013 §1.4). */
export const LIFECYCLE_EVENTS = {
  bootstrapCompleted: "app.bootstrap.completed",
  bootstrapFailed: "app.bootstrap.failed",
  shutdownCompleted: "app.shutdown.completed",
  shutdownFailed: "app.shutdown.failed",
  shutdownInitiated: "app.shutdown.initiated",
} as const;

export const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

export type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

/**
 * Longest wait for the logger to write out its last lines before the signal
 * is re-raised: a stuck transport must not keep the process alive.
 */
export const LOG_FLUSH_TIMEOUT_MS = 1000;

export interface ClosableApp {
  readonly close: () => Promise<void>;
}

/** The slice of `process` graceful shutdown needs; injectable for tests. */
export interface SignalTarget {
  readonly kill: (pid: number, signal: ShutdownSignal) => unknown;
  readonly once: (signal: ShutdownSignal, listener: () => void) => unknown;
  readonly pid: number;
}

export const logBootstrapCompleted = (
  logger: pino.Logger,
  details: { readonly nodeEnv: string; readonly port: number }
): void => {
  logger.info(
    {
      event: LIFECYCLE_EVENTS.bootstrapCompleted,
      nodeEnv: details.nodeEnv,
      port: details.port,
    },
    "Application started"
  );
};

/** `fatal` boot failure: the caller exits right after (ADR-0013 §3). */
export const logBootstrapFailed = (
  logger: pino.Logger,
  error: unknown
): void => {
  logger.fatal(
    {
      err: error instanceof Error ? error : new Error(String(error)),
      event: LIFECYCLE_EVENTS.bootstrapFailed,
    },
    "Bootstrap failed"
  );
};

/**
 * Waits until the lines already logged are written out: `pino-pretty` (dev)
 * runs in a worker thread, and a process ended by a signal never lets it
 * drain, so the last lines would be lost. Resolves after `timeoutMs` at the
 * latest and never rejects (a flush error only costs those lines).
 */
export const flushLogger = async (
  logger: pino.Logger,
  timeoutMs: number = LOG_FLUSH_TIMEOUT_MS
): Promise<void> => {
  const flushed = new Promise<void>((resolve) => {
    logger.flush(() => resolve());
  });
  // A ref'd timer on purpose: the transport worker is unref'd, so without it
  // the loop could empty during the wait and the process exit with code 0
  // instead of ending with the re-raised signal.
  await Promise.race([flushed, sleep(timeoutMs)]);
};

/**
 * Replaces `app.enableShutdownHooks()`: on the first `SIGTERM` / `SIGINT`,
 * logs `app.shutdown.initiated` before any Nest hook runs, closes the app
 * (`onModuleDestroy`, `onApplicationShutdown`...), logs
 * `app.shutdown.completed`, flushes the logger (`flushLogger`) and re-raises
 * the signal, as Nest does, so the process ends with it. A failed close is
 * logged and ends with exit code 1 (the process then exits on its own, and
 * Pino flushes its transport on exit).
 */
export const registerGracefulShutdown = (
  app: ClosableApp,
  logger: pino.Logger,
  target: SignalTarget = process,
  setExitCode: (code: number) => void = (code) => {
    process.exitCode = code;
  }
): void => {
  let shuttingDown = false;
  const shutdown = async (signal: ShutdownSignal): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info(
      { event: LIFECYCLE_EVENTS.shutdownInitiated, signal },
      "Shutdown initiated"
    );
    try {
      await app.close();
    } catch (error) {
      logger.error(
        { err: error, event: LIFECYCLE_EVENTS.shutdownFailed, signal },
        "Shutdown failed"
      );
      setExitCode(1);
      return;
    }
    logger.info(
      { event: LIFECYCLE_EVENTS.shutdownCompleted, signal },
      "Shutdown completed"
    );
    await flushLogger(logger);
    target.kill(target.pid, signal);
  };
  for (const signal of SHUTDOWN_SIGNALS) {
    target.once(signal, () => {
      shutdown(signal).catch(() => undefined);
    });
  }
};
