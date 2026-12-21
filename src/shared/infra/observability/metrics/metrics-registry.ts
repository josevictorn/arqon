import { Injectable } from "@nestjs/common";
import { collectDefaultMetrics, Registry } from "@prometheus-io/client";
import { EnvService } from "@/shared/infra/config/env.service";

/** `acme-cloud` → `acme_cloud_`: Prometheus names allow no `-` (ADR-0012). */
export const metricsPrefixOf = (appSlug: string): string =>
  `${appSlug.replaceAll("-", "_")}_`;

/**
 * The app's Prometheus registry (T3.08c): one per app, never the client's
 * global `register`, so tests that boot the app many times never hit
 * "metric already registered". Holds the default Node/process metrics,
 * prefixed by `APP_SLUG` (`acme_process_cpu_user_seconds_total`).
 *
 * A new metric is created once, by a singleton provider, with
 * `registers: [metricsRegistry.registry]`.
 */
@Injectable()
export class MetricsRegistry {
  readonly prefix: string;
  readonly registry = new Registry();

  constructor(env: EnvService) {
    this.prefix = metricsPrefixOf(env.get("APP_SLUG"));
    collectDefaultMetrics({ prefix: this.prefix, register: this.registry });
  }

  /** Every metric in the Prometheus text format (`text/plain; version=0.0.4`). */
  metrics(): Promise<string> {
    return this.registry.metrics();
  }
}
