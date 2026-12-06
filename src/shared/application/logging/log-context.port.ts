import type { LogAttributes } from "./logger.port";

/**
 * Enriches the canonical log line of the current unit of work (ADR-0013 §2,
 * ADR-0032) without emitting a new line, e.g. `set({ planId })`.
 */
export abstract class LogContextPort {
  /**
   * Merges `attributes` into the current unit of work only; a later call
   * overrides the same keys. The canonical fields (`statusCode`, `route`...)
   * always win over them. Outside a unit of work it does nothing: logging
   * never breaks a business flow.
   */
  abstract set(attributes: LogAttributes): void;
}
