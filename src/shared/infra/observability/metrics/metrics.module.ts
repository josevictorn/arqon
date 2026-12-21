import { Global, Module } from "@nestjs/common";
import { HttpServerMetrics } from "./http-server-metrics";
import { MetricsController } from "./metrics.controller";
import { MetricsRegistry } from "./metrics-registry";

/**
 * Prometheus metrics (T3.08c): the app's `MetricsRegistry`, the HTTP server
 * histogram (recorded by the hook of `configureHttpApp`) and `GET /metrics`.
 * Global, so any module can register its metrics in the same registry.
 */
@Global()
@Module({
  controllers: [MetricsController],
  exports: [MetricsRegistry, HttpServerMetrics],
  providers: [MetricsRegistry, HttpServerMetrics],
})
export class MetricsModule {}
