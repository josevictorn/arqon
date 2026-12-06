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
 * Replaces `app.enableShutdownHooks()`: on the first `SIGTERM` / `SIGINT`,
 * logs `app.shutdown.initiated` before any Nest hook runs, closes the app
 * (`onModuleDestroy`, `onApplicationShutdown`...), logs
 * `app.shutdown.completed` and re-raises the signal, as Nest does, so the
 * process ends with it. A failed close is logged and ends with exit code 1.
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
    target.kill(target.pid, signal);
  };
  for (const signal of SHUTDOWN_SIGNALS) {
    target.once(signal, () => {
      shutdown(signal).catch(() => undefined);
    });
  }
};
