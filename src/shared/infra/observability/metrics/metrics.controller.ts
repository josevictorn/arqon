import { Controller, Get, Header } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { prometheusContentType } from "@prometheus-io/client";
import { MetricsRegistry } from "./metrics-registry";

/**
 * `GET /metrics`, scraped by Prometheus. Out of the OpenAPI document; in
 * production it stays behind the network/ingress (no auth here).
 */
@ApiExcludeController()
@Controller("metrics")
export class MetricsController {
  constructor(private readonly metrics: MetricsRegistry) {}

  // TODO(T3.09): `@SkipRateLimit()`: a scrape must never be throttled.
  @Get()
  @Header("Content-Type", prometheusContentType)
  scrape(): Promise<string> {
    return this.metrics.metrics();
  }
}
