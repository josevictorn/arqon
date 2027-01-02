import { Module } from "@nestjs/common";
import { IamModule } from "@/modules/iam/iam.module";
import { RedisModule } from "@/shared/infra/cache/redis.module";
import { EnvModule } from "@/shared/infra/config/env.module";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { MongoReadModule } from "@/shared/infra/database/mongodb/mongo-read.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { HttpErrorsModule } from "@/shared/infra/http/errors/http-errors.module";
import { HealthModule } from "@/shared/infra/http/health/health.module";
import { MessagingModule } from "@/shared/infra/messaging/messaging.module";
import { WorkersModule } from "@/shared/infra/messaging/workers.module";
import { LoggingModule } from "@/shared/infra/observability/logging/logging.module";
import { MetricsModule } from "@/shared/infra/observability/metrics/metrics.module";
import { ResilienceModule } from "@/shared/infra/resilience/resilience.module";

/**
 * Root of the worker process (`main.worker.ts`). Its only routes are the
 * probes and `/metrics`; `HttpErrorsModule` keeps every other answer in
 * Problem Details (ADR-0029).
 */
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
    MetricsModule,
    HealthModule,
    ResilienceModule,
    MessagingModule,
    WorkersModule,
    IamModule,
  ],
})
export class WorkerAppModule {}
