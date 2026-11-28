import { Module } from "@nestjs/common";
import { EnvModule } from "@/shared/infra/config/env.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { HttpErrorsModule } from "@/shared/infra/http/errors/http-errors.module";
import { HealthController } from "@/shared/infra/http/health/health.controller";
import { ValidationModule } from "@/shared/infra/http/validation/validation.module";

@Module({
  controllers: [HealthController],
  imports: [EnvModule, PrismaModule, HttpErrorsModule, ValidationModule],
})
export class AppModule {}
