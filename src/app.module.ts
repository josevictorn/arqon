import { Module } from "@nestjs/common";
import { EnvModule } from "@/shared/infra/config/env.module";
import { HttpErrorsModule } from "@/shared/infra/http/errors/http-errors.module";
import { HealthController } from "@/shared/infra/http/health/health.controller";
import { ValidationModule } from "@/shared/infra/http/validation/validation.module";

@Module({
  controllers: [HealthController],
  imports: [EnvModule, HttpErrorsModule, ValidationModule],
})
export class AppModule {}
