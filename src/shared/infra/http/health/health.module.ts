import { Module } from "@nestjs/common";
import { DiscoveryModule } from "@nestjs/core";
import { HealthController } from "./health.controller";
import { MongoDbHealthIndicator } from "./indicators/mongodb.health-indicator";
import { PostgresHealthIndicator } from "./indicators/postgres.health-indicator";
import { RedisHealthIndicator } from "./indicators/redis.health-indicator";
import { ReadinessService } from "./readiness.service";

/**
 * `GET /health/live` and `GET /health/ready` (T3.08c), with the indicators of
 * the core stores. Another dependency registers its own `HealthIndicator` in
 * its module. Needs `EnvModule`, `LoggingModule` and the global store modules.
 */
@Module({
  controllers: [HealthController],
  imports: [DiscoveryModule],
  providers: [
    ReadinessService,
    PostgresHealthIndicator,
    MongoDbHealthIndicator,
    RedisHealthIndicator,
  ],
})
export class HealthModule {}
