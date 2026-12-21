import { Injectable } from "@nestjs/common";
import { Counter, Gauge } from "@prometheus-io/client";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";

/** Value of `<prefix>resilience_circuit_state`. */
export const CIRCUIT_STATE_VALUE = {
  closed: 0,
  halfOpen: 2,
  open: 1,
} as const;

export type CircuitStateValue =
  (typeof CIRCUIT_STATE_VALUE)[keyof typeof CIRCUIT_STATE_VALUE];

/** Names without the `APP_SLUG` prefix: there is no OTel semconv for them. */
export const RESILIENCE_METRIC_NAMES = {
  bulkheadRejections: "resilience_bulkhead_rejections_total",
  circuitState: "resilience_circuit_state",
  retries: "resilience_retries_total",
  timeouts: "resilience_timeouts_total",
} as const;

type IntegrationLabel = "integration";

/**
 * Prometheus metrics of the resilience policies (T3.10), prefixed by
 * `APP_SLUG`. The only label is `integration` (`<domain>.<provider>`, a closed
 * set declared in code), never the operation, tenant or user.
 */
@Injectable()
export class ResilienceMetrics {
  private readonly bulkheadRejections: Counter<IntegrationLabel>;
  private readonly circuitState: Gauge<IntegrationLabel>;
  private readonly retries: Counter<IntegrationLabel>;
  private readonly timeouts: Counter<IntegrationLabel>;

  constructor(metrics: MetricsRegistry) {
    const registers = [metrics.registry];
    const labelNames: IntegrationLabel[] = ["integration"];
    this.circuitState = new Gauge({
      help: "State of the circuit breaker of an integration: 0 closed, 1 open, 2 half-open.",
      labelNames,
      name: `${metrics.prefix}${RESILIENCE_METRIC_NAMES.circuitState}`,
      registers,
    });
    this.retries = new Counter({
      help: "Retries scheduled against an integration.",
      labelNames,
      name: `${metrics.prefix}${RESILIENCE_METRIC_NAMES.retries}`,
      registers,
    });
    this.timeouts = new Counter({
      help: "Attempts against an integration cancelled by the timeout.",
      labelNames,
      name: `${metrics.prefix}${RESILIENCE_METRIC_NAMES.timeouts}`,
      registers,
    });
    this.bulkheadRejections = new Counter({
      help: "Calls to an integration rejected because the bulkhead was full.",
      labelNames,
      name: `${metrics.prefix}${RESILIENCE_METRIC_NAMES.bulkheadRejections}`,
      registers,
    });
  }

  /** Starts the series at `closed` and every counter at 0. */
  register(integration: string): void {
    this.circuitState.set({ integration }, CIRCUIT_STATE_VALUE.closed);
    this.retries.inc({ integration }, 0);
    this.timeouts.inc({ integration }, 0);
    this.bulkheadRejections.inc({ integration }, 0);
  }

  setCircuitState(integration: string, value: CircuitStateValue): void {
    this.circuitState.set({ integration }, value);
  }

  recordRetry(integration: string): void {
    this.retries.inc({ integration });
  }

  recordTimeout(integration: string): void {
    this.timeouts.inc({ integration });
  }

  recordBulkheadRejection(integration: string): void {
    this.bulkheadRejections.inc({ integration });
  }
}
