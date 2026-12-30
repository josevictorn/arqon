import { Injectable } from "@nestjs/common";
import { Histogram } from "@prometheus-io/client";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import type { DeliveryOutcome } from "./canonical-delivery-log";

/** Without the `APP_SLUG` prefix: there is no OTel semconv for it. */
export const EVENT_DELIVERY_DURATION = "event_delivery_duration_seconds";

/** Up to `EVENT_HANDLER_TIMEOUT_MS` (30 s by default) and a bit beyond. */
const DURATION_BUCKETS_SECONDS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60,
];
const MS_PER_SECOND = 1000;

/**
 * Duration of the executions (T4.12a). `consumer` comes from the code: only
 * registered consumers are claimed. Never the event, tenant or delivery id.
 */
@Injectable()
export class EventDeliveryMetrics {
  private readonly duration: Histogram<"consumer" | "outcome">;

  constructor(metrics: MetricsRegistry) {
    this.duration = new Histogram({
      buckets: DURATION_BUCKETS_SECONDS,
      help: "Duration of the executions of event deliveries, by consumer and outcome (completed, failed, dead, lease_lost).",
      labelNames: ["consumer", "outcome"],
      name: `${metrics.prefix}${EVENT_DELIVERY_DURATION}`,
      registers: [metrics.registry],
    });
  }

  recordExecution(
    consumer: string,
    outcome: DeliveryOutcome,
    durationMs: number
  ): void {
    this.duration.observe({ consumer, outcome }, durationMs / MS_PER_SECOND);
  }
}
