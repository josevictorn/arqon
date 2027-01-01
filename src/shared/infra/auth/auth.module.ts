import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { CryptographyModule } from "@/integrations/cryptography/cryptography.module";
import { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import { JwtAuthGuard } from "./jwt-auth.guard";
import { RedisSessionRevocation } from "./redis-session-revocation";

/**
 * Authentication of the API (T5.06a, ADR-0042): `JwtAuthGuard` as a global
 * guard. Nest runs global guards in the order their modules are imported, so
 * it must come before `RateLimitModule`, which counts by user. Not in the
 * worker, whose only routes are probes. Needs `EnvModule`,
 * `RequestContextModule`, `LoggingModule` and `RedisModule`.
 */
@Module({
  exports: [SessionRevocationPort],
  imports: [CryptographyModule],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: SessionRevocationPort, useClass: RedisSessionRevocation },
  ],
})
export class AuthModule {}
