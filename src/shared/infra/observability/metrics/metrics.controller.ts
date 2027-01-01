import { Controller, Get, Header } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { prometheusContentType } from "@prometheus-io/client";
import { Public } from "@/shared/infra/auth/public.decorator";
import { SkipRateLimit } from "@/shared/infra/http/rate-limit/rate-limit.decorator";
import { MetricsRegistry } from "./metrics-registry";

/**
 * `GET /metrics`, scraped by Prometheus. Out of the OpenAPI document; in
 * production it stays behind the network/ingress (no auth here). A scrape is
 * never rate limited.
 */
@ApiExcludeController()
@Public()
@SkipRateLimit()
@Controller("metrics")
export class MetricsController {
  constructor(private readonly metrics: MetricsRegistry) {}

  @Get()
  @Header("Content-Type", prometheusContentType)
  scrape(): Promise<string> {
    return this.metrics.metrics();
  }
}
