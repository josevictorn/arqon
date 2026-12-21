import { Global, Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { ResilienceMetrics } from "./resilience.metrics";
import { ResilienceRegistry } from "./resilience.registry";
import { ResilientMethodsExplorer } from "./resilient-methods.explorer";

/**
 * Resilience of the calls to external providers (T3.10, ADR-0005): the
 * `ResilienceRegistry` and the binding of every `@Resilient` method at boot.
 * Global, so any integration module uses it. Needs the global `LoggingModule`
 * and `MetricsModule`.
 */
@Global()
@Module({
  exports: [ResilienceRegistry],
  imports: [DiscoveryModule],
  providers: [ResilienceMetrics, ResilienceRegistry, ResilientMethodsExplorer],
})
export class ResilienceModule {}
