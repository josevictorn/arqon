import { setTimeout as sleep } from "node:timers/promises";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import { RedisModule } from "@/shared/infra/cache/redis.module";
import { EnvModule } from "@/shared/infra/config/env.module";
import { describeSessionRevocationContract } from "@/test/contracts/session-revocation.contract";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { getTestRedisNamespace, withRedisClient } from "@/test/support/redis";
import { RedisSessionRevocation } from "./redis-session-revocation";

const TTL_SECONDS = 2;
const MARGIN_MS = 200;

describe("RedisSessionRevocation (int)", () => {
  let moduleRef: TestingModule;
  let sessions: SessionRevocationPort;

  beforeAll(async () => {
    vi.stubEnv("JWT_ACCESS_EXPIRES_IN", `${TTL_SECONDS}s`);
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, RedisModule],
      providers: [
        { provide: SessionRevocationPort, useClass: RedisSessionRevocation },
      ],
    }).compile();
    await moduleRef.init();
    sessions = moduleRef.get(SessionRevocationPort);
  });

  afterAll(async () => {
    await moduleRef.close();
    vi.unstubAllEnvs();
  });

  describeSessionRevocationContract("RedisSessionRevocation", () => ({
    expire: () => sleep(TTL_SECONDS * 1000 + MARGIN_MS),
    sessions,
  }));

  it("writes the key of iam/spec.md §5.2, with the TTL of the access token", async () => {
    const sessionId = fakeUuidV7();

    await sessions.revoke(sessionId);

    const key = `${getTestRedisNamespace()}${process.env.APP_SLUG}:iam:session:revoked:${sessionId}`;
    const [value, ttl] = await withRedisClient((client) =>
      Promise.all([client.get(key), client.pttl(key)])
    );
    expect(value).toBe("1");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(TTL_SECONDS * 1000);
  });
});
