import { Injectable } from "@nestjs/common";
import { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import { CacheGateway } from "@/shared/application/gateways/cache.gateway";
import { EnvService } from "@/shared/infra/config/env.service";

/** `iam/spec.md` §5.2. Nobody else reads or writes this key (ADR-0042). */
const keyOf = (sessionId: string): string => `iam:session:revoked:${sessionId}`;
const REVOKED = 1;

/**
 * `SessionRevocationPort` on Redis (T5.06a). The entry lives as long as an
 * access token: after that, every token of the session has expired.
 */
@Injectable()
export class RedisSessionRevocation extends SessionRevocationPort {
  private readonly ttlSeconds: number;

  constructor(
    private readonly cache: CacheGateway,
    env: EnvService
  ) {
    super();
    this.ttlSeconds = env.get("JWT_ACCESS_EXPIRES_IN");
  }

  async isRevoked(sessionId: string): Promise<boolean> {
    return (await this.cache.get(keyOf(sessionId))) !== null;
  }

  async revoke(sessionId: string): Promise<void> {
    await this.cache.set(keyOf(sessionId), REVOKED, {
      ttlSeconds: this.ttlSeconds,
    });
  }
}
