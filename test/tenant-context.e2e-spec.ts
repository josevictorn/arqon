import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  type MemberAuthorizationContext,
  MemberAuthorizationPort,
} from "@/shared/application/auth/member-authorization.port";
import { PermissionCacheInvalidationPort } from "@/shared/application/auth/permission-cache-invalidation.port";
import { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { MEMBER_LOOKUP_LIMIT } from "@/shared/infra/auth/member-lookup.limiter";
import { PermissionCacheInvalidationModule } from "@/shared/infra/auth/permission-cache-invalidation.module";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { FakeMemberAuthorization } from "@/test/fakes/fake-member-authorization";
import { loginAs, type TestLogin } from "@/test/support/access-token";
import { createTestApp, type TestApp } from "@/test/support/create-test-app";
import { deferred } from "@/test/support/deferred";
import { createExampleTables } from "@/test/support/example-module/infra/persistence/prisma/example-tables";
import {
  FIXTURES_PREFIX,
  fixedOrganizationRpm,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";
import { ownerQuery } from "@/test/support/outbox-rows";

const BASE = `/${FIXTURES_PREFIX}/tenancy`;
/** Below the global limit, so the `RateLimit-*` headers are the organization's. */
const ORGANIZATION_RPM = 20;

const newId = () => UniqueEntityID.create().toString();

describe("Active tenant (T5.06b)", () => {
  const members = new FakeMemberAuthorization();
  let testApp: TestApp;
  let login: TestLogin;
  let organizationId: string;

  const get = (
    path: string,
    headers: Record<string, string> = {},
    { headers: credentials }: TestLogin = login
  ) =>
    testApp.inject({
      headers: { ...credentials, ...headers },
      method: "GET",
      url: `${BASE}/${path}`,
    });

  const inOrganization = (id: string) => ({ "x-organization-id": id });

  const invalidate = (id: string) =>
    testApp.app.get(PermissionCacheInvalidationPort).invalidateOrganization(id);

  beforeAll(async () => {
    await createExampleTables();
    testApp = await createTestApp({
      imports: [HttpFixturesModule, PermissionCacheInvalidationModule],
      overrides: [
        { provide: MemberAuthorizationPort, useValue: members },
        {
          provide: OrganizationRateLimitPolicy,
          useValue: fixedOrganizationRpm(ORGANIZATION_RPM),
        },
      ],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  /** A new user, member of a new organization, in every test. */
  beforeEach(async () => {
    login = await loginAs(testApp.app, { sub: newId() });
    organizationId = newId();
    members.addMember({ organizationId, userId: login.payload.sub });
  });

  it("gives a member their organization, by route and by header", async () => {
    const responses = [
      await get(`organizations/${organizationId}`),
      await get(`by-organization-id/${organizationId}`),
      await get("current", inOrganization(organizationId)),
    ];

    for (const response of responses) {
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        organizationId,
        tenantId: organizationId,
      });
    }
  });

  it.each([
    ["en", "You do not have access to this organization."],
    ["pt-BR", "Você não tem acesso a esta organização."],
  ])(
    "answers 403 in another organization, by route and by header (%s)",
    async (language, detail) => {
      const other = newId();
      members.addMember({ organizationId: other, userId: newId() });
      const accept = { "accept-language": language };

      const responses = [
        await get(`organizations/${other}`, accept),
        await get("current", { ...accept, ...inOrganization(other) }),
        // Same answer when the organization does not exist.
        await get("current", { ...accept, ...inOrganization(newId()) }),
      ];

      for (const response of responses) {
        expect(response.statusCode).toBe(403);
        expect(response.headers["content-type"]).toContain(
          "application/problem+json"
        );
        expect(response.json()).toMatchObject({
          code: "TENANCY.NOT_A_MEMBER_OF_ORGANIZATION",
          detail,
        });
      }
    }
  );

  it("answers 400 when route and header differ, and accepts equal ids", async () => {
    const other = newId();
    members.addMember({
      organizationId: other,
      userId: login.payload.sub,
    });
    const url = `organizations/${organizationId}`;

    const different = await get(url, inOrganization(other));
    const equal = await get(url, inOrganization(organizationId));

    expect(different.statusCode).toBe(400);
    expect(different.json()).toMatchObject({
      code: "TENANCY.INVALID_ORGANIZATION_CONTEXT",
    });
    expect(equal.statusCode).toBe(200);
  });

  it("answers 400 to an id that is not a UUIDv7", async () => {
    const responses = [
      await get("organizations/acme"),
      await get("current", inOrganization("acme")),
    ];

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([400, 400]);
  });

  it("demands a session with MFA when the organization requires it", async () => {
    const userId = login.payload.sub;
    members.addMember({ organizationId, requireMfa: true, userId });
    const withMfa = await loginAs(testApp.app, { mfa: true, sub: userId });
    const headers = inOrganization(organizationId);

    const refused = await get("current", headers);
    const accepted = await get("current", headers, withMfa);

    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({
      code: "TENANCY.MFA_REQUIRED_BY_ORGANIZATION",
    });
    expect(accepted.statusCode).toBe(200);
  });

  it("asks the port once, and again after an invalidation", async () => {
    const key = { organizationId, userId: login.payload.sub };
    const headers = inOrganization(organizationId);
    const before = members.calls.length;

    await get("current", headers);
    await get("current", headers);
    expect(members.calls.slice(before)).toEqual([key]);

    members.removeMember(key);
    await invalidate(organizationId.toUpperCase());

    expect((await get("current", headers)).statusCode).toBe(403);
    expect(members.calls.slice(before)).toEqual([key, key]);
  });

  it("does not restore a revoked access with a lookup that was in progress", async () => {
    const key = { organizationId, userId: login.payload.sub };
    const headers = inOrganization(organizationId);
    const stale = await members.getContext(key);
    const lookup = deferred<MemberAuthorizationContext>();
    const asked = vi
      .spyOn(members, "getContext")
      .mockReturnValueOnce(lookup.promise);

    try {
      const slow = get("current", headers);
      await vi.waitFor(() => expect(asked).toHaveBeenCalled());
      members.removeMember(key);
      await invalidate(organizationId);
      lookup.resolve(stale);

      expect((await slow).statusCode).toBe(200);
      expect((await get("current", headers)).statusCode).toBe(403);
    } finally {
      asked.mockRestore();
    }
  });

  it("limits the lookups of a user, but not the organization in the cache", async () => {
    const headers = inOrganization(organizationId);
    const before = members.calls.length;
    expect((await get("current", headers)).statusCode).toBe(200);

    const statuses: number[] = [];
    for (let lookup = 1; lookup < MEMBER_LOOKUP_LIMIT; lookup += 1) {
      // Alternates routes: the limit is one for all of them.
      const id = newId();
      // biome-ignore lint/performance/noAwaitInLoops: the order of the requests is what is tested.
      const response = await (lookup % 2 === 0
        ? get(`organizations/${id}`)
        : get("current", inOrganization(id)));
      statuses.push(response.statusCode);
    }
    expect(new Set(statuses)).toEqual(new Set([403]));
    expect(members.calls.length - before).toBe(MEMBER_LOOKUP_LIMIT);

    const refused = await get("current", inOrganization(newId()));
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toMatchObject({ code: "COMMON.TOO_MANY_REQUESTS" });
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(members.calls.length - before).toBe(MEMBER_LOOKUP_LIMIT);

    const cached = await get("current", headers);
    expect(cached.statusCode).toBe(200);
  });

  it("does not spend the quota of an organization on a 429", async () => {
    const outsider = await loginAs(testApp.app, { sub: newId() });
    const headers = inOrganization(organizationId);
    const responses = await Promise.all(
      Array.from({ length: MEMBER_LOOKUP_LIMIT + 1 }, () =>
        get("current", headers, outsider)
      )
    );

    expect(
      responses.filter(({ statusCode }) => statusCode === 429)
    ).toHaveLength(1);
    expect((await get("current", headers)).headers).toMatchObject({
      "ratelimit-remaining": String(ORGANIZATION_RPM - 1),
    });
  });

  it("does not spend the rate limit of the organization on a refused request", async () => {
    const outsider = await loginAs(testApp.app, { sub: newId() });
    const headers = inOrganization(organizationId);

    const refused = await get("current", headers, outsider);
    const accepted = await get("current", headers);

    expect(refused.statusCode).toBe(403);
    expect(accepted.statusCode).toBe(200);
    expect(accepted.headers).toMatchObject({
      "ratelimit-limit": String(ORGANIZATION_RPM),
      "ratelimit-remaining": String(ORGANIZATION_RPM - 1),
    });
  });

  it("lets RLS show only the rows of the resolved organization", async () => {
    await ownerQuery(
      `INSERT INTO example_widgets (id, organization_id, title, version)
       VALUES ($1, $2, 'mine', 1), ($3, $4, 'theirs', 1)`,
      [newId(), organizationId, newId(), newId()]
    );

    const withTenant = await get("widgets", inOrganization(organizationId));
    const upperCase = await get(
      "widgets",
      inOrganization(organizationId.toUpperCase())
    );
    const withoutTenant = await get("widgets");

    expect(withTenant.json()).toEqual({ titles: ["mine"] });
    expect(upperCase.json()).toEqual({ titles: ["mine"] });
    expect(withoutTenant.json()).toEqual({ titles: [] });
  });

  it("never takes the tenant from the body", async () => {
    const response = await testApp.inject({
      headers: login.headers,
      method: "POST",
      payload: { organizationId },
      url: `${BASE}/optional`,
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ tenantId: null });
  });

  it("fails @CurrentTenant() when the request names no organization", async () => {
    expect((await get("current")).statusCode).toBe(500);
  });

  it("asks for the login before looking at the organization", async () => {
    const response = await testApp.inject({
      headers: inOrganization("acme"),
      method: "GET",
      url: `${BASE}/current`,
    });

    expect(response.statusCode).toBe(401);
  });

  it("refuses every organization until the port is configured", async () => {
    const unconfigured = await createTestApp({ imports: [HttpFixturesModule] });
    try {
      // Not the user of `beforeEach`: both apps share the cache in Redis.
      const { headers } = await loginAs(unconfigured.app, { sub: newId() });
      const response = await unconfigured.inject({
        headers,
        method: "GET",
        url: `${BASE}/organizations/${organizationId}`,
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({
        code: "TENANCY.NOT_A_MEMBER_OF_ORGANIZATION",
      });
    } finally {
      await unconfigured.close();
    }
  });

  // Last one: it leaves the app without Redis.
  it("never answers 2xx while Redis is down", async () => {
    testApp.app.get(RedisService).client.disconnect();

    const response = await get("current", inOrganization(organizationId));

    expect(response.statusCode).toBe(500);
  });
});
