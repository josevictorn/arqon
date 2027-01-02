import { type DynamicModule, Module } from "@nestjs/common";
import { IamModule } from "@/modules/iam/iam.module";
import { AuthModule } from "@/shared/infra/auth/auth.module";
import { RedisModule } from "@/shared/infra/cache/redis.module";
import { EnvModule } from "@/shared/infra/config/env.module";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { MongoReadModule } from "@/shared/infra/database/mongodb/mongo-read.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { HttpErrorsModule } from "@/shared/infra/http/errors/http-errors.module";
import { HealthModule } from "@/shared/infra/http/health/health.module";
import { RateLimitModule } from "@/shared/infra/http/rate-limit/rate-limit.module";
import { ValidationModule } from "@/shared/infra/http/validation/validation.module";
import { MessagingModule } from "@/shared/infra/messaging/messaging.module";
import { WorkersModule } from "@/shared/infra/messaging/workers.module";
import { LoggingModule } from "@/shared/infra/observability/logging/logging.module";
import { MetricsModule } from "@/shared/infra/observability/metrics/metrics.module";
import { ResilienceModule } from "@/shared/infra/resilience/resilience.module";

export interface AppModuleOptions {
  /** `RUN_WORKERS_IN_API`: also runs the workers in this process. */
  readonly runWorkers: boolean;
}

@Module({
  imports: [
    EnvModule,
    RequestContextModule,
    LoggingModule,
    PrismaModule,
    UnitOfWorkModule,
    MongoReadModule,
    RedisModule,
    HttpErrorsModule,
    ValidationModule,
    MetricsModule,
    HealthModule,
    // Before `RateLimitModule`: global guards run in this order (ADR-0042).
    AuthModule.register(),
    RateLimitModule,
    ResilienceModule,
    MessagingModule,
    IamModule,
  ],
})
export class AppModule {
  /**
   * A method, not an `if` in the decorator: that one would run on import,
   * before `loadEnv()` reads the `.env` file.
   */
  static register(options: AppModuleOptions): DynamicModule {
    return {
      imports: options.runWorkers ? [WorkersModule] : [],
      module: AppModule,
    };
  }
}
