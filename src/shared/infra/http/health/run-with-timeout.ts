/** A check that took longer than `HEALTH_CHECK_TIMEOUT_MS`. */
export class HealthCheckTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Health check timed out after ${timeoutMs} ms.`);
    this.name = "HealthCheckTimeoutError";
  }
}

const ignore = (): void => undefined;

/**
 * Runs `work`, rejecting with `HealthCheckTimeoutError` after `timeoutMs`.
 * Drivers take no cancellation signal, so the pending promise is abandoned,
 * not cancelled: its late rejection is swallowed (never an unhandled
 * rejection) and the timer is always cleared. A synchronous `throw` in
 * `work` becomes a rejection.
 */
export const runWithTimeout = async (
  work: () => Promise<void>,
  timeoutMs: number
): Promise<void> => {
  const pending = Promise.resolve().then(work);
  pending.catch(ignore);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new HealthCheckTimeoutError(timeoutMs)),
      timeoutMs
    );
  });
  try {
    await Promise.race([pending, timeout]);
  } finally {
    clearTimeout(timer);
  }
};
