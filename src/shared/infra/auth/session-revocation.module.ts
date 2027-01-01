import { Module } from "@nestjs/common";
import { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import { RedisSessionRevocation } from "./redis-session-revocation";

/**
 * `SessionRevocationPort` for whoever revokes sessions (`iam`, T6.03) and for
 * `AuthModule`. Apart from `AuthModule`, which registers global guards and so
 * is imported only once, by `AppModule`. Needs `EnvModule` and `RedisModule`.
 */
@Module({
  exports: [SessionRevocationPort],
  providers: [
    { provide: SessionRevocationPort, useClass: RedisSessionRevocation },
  ],
})
export class SessionRevocationModule {}
