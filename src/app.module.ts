import { Module } from "@nestjs/common";
import { RedisModule } from "@/shared/infra/cache/redis.module";
import { EnvModule } from "@/shared/infra/config/env.module";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { MongoReadModule } from "@/shared/infra/database/mongodb/mongo-read.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { HttpErrorsModule } from "@/shared/infra/http/errors/http-errors.module";
import { HealthController } from "@/shared/infra/http/health/health.controller";
import { ValidationModule } from "@/shared/infra/http/validation/validation.module";
import { LoggingModule } from "@/shared/infra/observability/logging/logging.module";

@Module({
  controllers: [HealthController],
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
  ],
})
export class AppModule {}
