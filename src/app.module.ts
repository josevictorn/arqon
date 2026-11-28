import { Module } from "@nestjs/common";
import { EnvModule } from "@/shared/infra/config/env.module";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { HttpErrorsModule } from "@/shared/infra/http/errors/http-errors.module";
import { HealthController } from "@/shared/infra/http/health/health.controller";
import { ValidationModule } from "@/shared/infra/http/validation/validation.module";

@Module({
  controllers: [HealthController],
  imports: [
    EnvModule,
    RequestContextModule,
    PrismaModule,
    HttpErrorsModule,
    ValidationModule,
  ],
})
export class AppModule {}
