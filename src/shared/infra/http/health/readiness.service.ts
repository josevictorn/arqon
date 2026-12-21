import { Injectable, type OnModuleInit } from "@nestjs/common";
import { DiscoveryService } from "@nestjs/core";
import { EnvService } from "@/shared/infra/config/env.service";
import { HealthIndicator } from "./health-indicator";
import { HealthCheckTimeoutError, runWithTimeout } from "./run-with-timeout";

export type HealthCheckStatus = "up" | "down";

export interface ReadinessReport {
  readonly checks: Readonly<Record<string, HealthCheckStatus>>;
  /** Why each `down` check failed: `timeout` or the error's `name`, never its message. */
  readonly failures: Readonly<Record<string, string>>;
  readonly status: "ok" | "error";
}

/** Thrown at boot when two `HealthIndicator`s share a `name`. */
export class DuplicateHealthIndicatorError extends Error {
  readonly indicatorName: string;

  constructor(indicatorName: string) {
    super(`Health indicator "${indicatorName}" is registered more than once.`);
    this.name = "DuplicateHealthIndicatorError";
    this.indicatorName = indicatorName;
  }
}

const TIMEOUT_REASON = "timeout";
const UNKNOWN_REASON = "unknown";

const reasonOf = (error: unknown): string => {
  if (error instanceof HealthCheckTimeoutError) {
    return TIMEOUT_REASON;
  }
  return error instanceof Error ? error.name : UNKNOWN_REASON;
};

/**
 * Readiness of the app (T3.08c): runs every `HealthIndicator` in parallel,
 * each bounded by `HEALTH_CHECK_TIMEOUT_MS`. Nest has no multi-providers, so
 * the indicators are discovered among the singleton providers at boot.
 */
@Injectable()
export class ReadinessService implements OnModuleInit {
  private indicators: readonly HealthIndicator[] = [];
  private readonly timeoutMs: number;

  constructor(
    private readonly discovery: DiscoveryService,
    env: EnvService
  ) {
    this.timeoutMs = env.get("HEALTH_CHECK_TIMEOUT_MS");
  }

  onModuleInit(): void {
    const found = new Set<HealthIndicator>();
    for (const wrapper of this.discovery.getProviders()) {
      if (wrapper.instance instanceof HealthIndicator) {
        found.add(wrapper.instance);
      }
    }
    const names = new Set<string>();
    for (const indicator of found) {
      if (names.has(indicator.name)) {
        throw new DuplicateHealthIndicatorError(indicator.name);
      }
      names.add(indicator.name);
    }
    this.indicators = [...found].sort((a, b) => a.name.localeCompare(b.name));
  }

  async check(): Promise<ReadinessReport> {
    const results = await Promise.all(
      this.indicators.map(async (indicator) => {
        try {
          await runWithTimeout(() => indicator.check(), this.timeoutMs);
          return { name: indicator.name, reason: undefined };
        } catch (error) {
          return { name: indicator.name, reason: reasonOf(error) };
        }
      })
    );
    const checks: Record<string, HealthCheckStatus> = {};
    const failures: Record<string, string> = {};
    for (const { name, reason } of results) {
      checks[name] = reason === undefined ? "up" : "down";
      if (reason !== undefined) {
        failures[name] = reason;
      }
    }
    return {
      checks,
      failures,
      status: Object.keys(failures).length === 0 ? "ok" : "error",
    };
  }
}
