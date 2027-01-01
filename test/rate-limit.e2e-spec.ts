import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { TestingModuleBuilder } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemberAuthorizationPort } from "@/shared/application/auth/member-authorization.port";
import { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import { FakeMemberAuthorization } from "@/test/fakes/fake-member-authorization";
import { loginAs } from "@/test/support/access-token";
import { createHttpTestApp } from "@/test/support/create-http-test-app";
import {
  FIXTURES_PREFIX,
  fixedOrganizationRpm,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";

const ENGLISH_DETAIL = /^Too many requests\. Try again in \d+ seconds\.$/u;
const BASE = `/${FIXTURES_PREFIX}/rate-limit`;
const TENANT_URL = `/${FIXTURES_PREFIX}/tenancy/current`;
const NO_TENANT_URL = `/${FIXTURES_PREFIX}/auth/bare`;
const ORG_A = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b";
const ORG_B = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6c";

const members = new FakeMemberAuthorization();

const createApp = () =>
  createHttpTestApp([HttpFixturesModule], {
    configure: (builder: TestingModuleBuilder) => {
      builder
        .overrideProvider(OrganizationRateLimitPolicy)
        .useValue(fixedOrganizationRpm(1));
    },
    overrides: [{ provide: MemberAuthorizationPort, useValue: members }],
  });

describe("Distributed rate limit (T3.09)", () => {
  let app: NestFastifyApplication;

  const get = (
    url: string,
    {
      headers = {},
      remoteAddress,
    }: { headers?: Record<string, string>; remoteAddress?: string } = {}
  ) =>
    app.inject({
      headers,
      method: "GET",
      url,
      ...(remoteAddress === undefined ? {} : { remoteAddress }),
    });

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("answers 200, 200 and then 429 in translated Problem Details with Retry-After", async () => {
    const first = await get(`${BASE}/by-ip`);
    const second = await get(`${BASE}/by-ip`);
    const third = await get(`${BASE}/by-ip`, {
      headers: { "accept-language": "pt-BR" },
    });

    expect([first.statusCode, second.statusCode, third.statusCode]).toEqual([
      200, 200, 429,
    ]);
    expect(first.headers).toMatchObject({
      "ratelimit-limit": "2",
      "ratelimit-remaining": "1",
    });
    expect(second.headers["ratelimit-remaining"]).toBe("0");
    expect(Number(first.headers["ratelimit-reset"])).toBeGreaterThan(0);

    const retryAfter = Number(third.headers["retry-after"]);
    expect(retryAfter).toBeGreaterThan(0);
    expect(third.headers["content-type"]).toContain("application/problem+json");
    expect(third.headers["ratelimit-remaining"]).toBe("0");
    expect(third.json()).toMatchObject({
      code: "COMMON.TOO_MANY_REQUESTS",
      detail: `Muitas requisições. Tente novamente em ${retryAfter} segundos.`,
      status: 429,
    });

    const inEnglish = await get(`${BASE}/by-ip`, {
      headers: { "accept-language": "en" },
    });
    expect(inEnglish.json().detail).toMatch(ENGLISH_DETAIL);
  });

  it("keeps independent counters per client IP", async () => {
    const fromA = () => get(`${BASE}/by-ip`, { remoteAddress: "10.0.0.1" });
    const fromB = () => get(`${BASE}/by-ip`, { remoteAddress: "10.0.0.2" });

    await fromA();
    await fromA();

    expect((await fromA()).statusCode).toBe(429);
    expect((await fromB()).statusCode).toBe(200);
  });

  it("shares the counter between two app instances (replicas) through Redis", async () => {
    const replica = await createApp();
    try {
      const first = await app.inject({ method: "GET", url: `${BASE}/single` });
      const second = await replica.inject({
        method: "GET",
        url: `${BASE}/single`,
      });

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(429);
    } finally {
      await replica.close();
    }
  });

  it("limits each organization by the RPM of OrganizationRateLimitPolicy", async () => {
    const { headers, payload } = await loginAs(app);
    members.addMember({ organizationId: ORG_A, userId: payload.sub });
    members.addMember({ organizationId: ORG_B, userId: payload.sub });
    const asOrg = (organizationId: string) =>
      get(TENANT_URL, {
        headers: { ...headers, "x-organization-id": organizationId },
      });

    const firstA = await asOrg(ORG_A);
    const secondA = await asOrg(ORG_A);
    const firstB = await asOrg(ORG_B);

    expect(firstA.statusCode).toBe(200);
    expect(firstA.headers["ratelimit-limit"]).toBe("1");
    expect(secondA.statusCode).toBe(429);
    expect(secondA.json().code).toBe("COMMON.TOO_MANY_REQUESTS");
    expect(firstB.statusCode).toBe(200);
  });

  it("does not apply the organization limit without a tenant", async () => {
    const { headers } = await loginAs(app);
    const responses = [
      await get(NO_TENANT_URL, { headers }),
      await get(NO_TENANT_URL, { headers }),
    ];

    expect(responses.map((response) => response.statusCode)).toEqual([
      200, 200,
    ]);
  });
});
