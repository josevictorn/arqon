/**
 * One dependency checked by `GET /health/ready` (T3.08c). Registering a new
 * one = a provider extending this class in any module's `providers`: the
 * `ReadinessService` discovers every instance at boot, no list to edit.
 */
export abstract class HealthIndicator {
  /** Key in `checks` (`postgres`, `mongodb`...): unique, lowercase, stable. */
  abstract readonly name: string;

  /**
   * Resolves when the dependency answers. Rejecting, or taking longer than
   * `HEALTH_CHECK_TIMEOUT_MS`, makes it `down`. Its error never reaches the
   * response body: only the error's `name` goes to the canonical log line.
   */
  abstract check(): Promise<void>;
}
