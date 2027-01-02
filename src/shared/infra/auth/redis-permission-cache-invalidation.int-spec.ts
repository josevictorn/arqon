import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PermissionCacheInvalidationPort } from "@/shared/application/auth/permission-cache-invalidation.port";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { RedisModule } from "@/shared/infra/cache/redis.module";
import { EnvModule } from "@/shared/infra/config/env.module";
import { describePermissionCacheInvalidationContract } from "@/test/contracts/permission-cache-invalidation.contract";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { getTestRedisNamespace, withRedisClient } from "@/test/support/redis";
import { PermissionCacheInvalidationModule } from "./permission-cache-invalidation.module";

const TWO_HOURS = 7200;
const MARGIN_SECONDS = 60;

const physicalKey = (organizationId: string) =>
  `${getTestRedisNamespace()}${process.env.APP_SLUG}:permissions:org:${organizationId}:version`;

const versionOf = (organizationId: string) =>
  withRedisClient((client) => client.get(physicalKey(organizationId)));

describe("RedisPermissionCacheInvalidation (int)", () => {
  let moduleRef: TestingModule;
  let invalidation: PermissionCacheInvalidationPort;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, RedisModule, PermissionCacheInvalidationModule],
    }).compile();
    await moduleRef.init();
    invalidation = moduleRef.get(PermissionCacheInvalidationPort);
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  describePermissionCacheInvalidationContract(
    "RedisPermissionCacheInvalidation",
    () => ({ invalidation, stateOf: versionOf })
  );

  it("writes the key of tenancy/spec.md §5.2: a UUIDv7, for 2 h", async () => {
    const organizationId = fakeUuidV7();

    await invalidation.invalidateOrganization(organizationId);

    const version: unknown = JSON.parse(
      (await versionOf(organizationId)) ?? "null"
    );
    const ttl = await withRedisClient((client) =>
      client.ttl(physicalKey(organizationId))
    );
    expect(UniqueEntityID.parse(String(version)).isRight()).toBe(true);
    expect(ttl).toBeGreaterThan(TWO_HOURS - MARGIN_SECONDS);
    expect(ttl).toBeLessThanOrEqual(TWO_HOURS);
  });
});
