import type { ExecutionContext } from "@nestjs/common";
import type { ThrottlerOptions, ThrottlerStorage } from "@nestjs/throttler";
import { describe, expect, it, vi } from "vitest";
import type { RequestContextPort } from "@/shared/application/context/request-context.port";
import type { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import type { EnvService } from "@/shared/infra/config/env.service";
import { EnvOrganizationRateLimitPolicy } from "./env-organization-rate-limit.policy";
import {
  buildRateLimitOptions,
  ORGANIZATION_WINDOW_MS,
} from "./rate-limit.options";

const ORG_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a03";
const CONTEXT = {} as ExecutionContext;
const WITHOUT_TENANT = /without a tenant/u;

const envOf = (values: Record<string, number>) =>
  ({ get: (key: string) => values[key] }) as unknown as EnvService;

const contextWithTenant = (tenantId: string | null) =>
  ({
    current: () => ({ tenantId }),
  }) as unknown as RequestContextPort;

const throttlersOf = (tenantId: string | null, rpm = 30) => {
  const policy: OrganizationRateLimitPolicy = {
    getRpm: vi.fn(() => Promise.resolve(rpm)),
  };
  const options = buildRateLimitOptions({
    env: envOf({
      RATE_LIMIT_DEFAULT_LIMIT: 7,
      RATE_LIMIT_DEFAULT_TTL_MS: 9000,
    }),
    policy,
    requestContext: contextWithTenant(tenantId),
    storage: {} as ThrottlerStorage,
  });
  if (Array.isArray(options)) {
    throw new Error("expected the object form of the options");
  }
  const [defaults, organization] = options.throttlers as [
    ThrottlerOptions,
    ThrottlerOptions,
  ];
  return { defaults, options, organization, policy };
};

const resolve = (value: ThrottlerOptions["limit"] | undefined) =>
  typeof value === "function" ? value(CONTEXT) : value;

describe("buildRateLimitOptions", () => {
  it("takes the global limit from the env and leaves the headers to the guard", () => {
    const { defaults, options } = throttlersOf(null);

    expect(defaults).toEqual({ limit: 7, name: "default", ttl: 9000 });
    expect(options.setHeaders).toBe(false);
  });

  it("limits a tenant by the policy RPM in a 1-minute window", async () => {
    const { organization, policy } = throttlersOf(ORG_ID, 30);

    expect(organization.name).toBe("organization");
    expect(organization.ttl).toBe(ORGANIZATION_WINDOW_MS);
    await expect(organization.skipIf?.(CONTEXT)).toBe(false);
    await expect(resolve(organization.limit)).resolves.toBe(30);
    expect(policy.getRpm).toHaveBeenCalledWith(ORG_ID);
  });

  it("skips the organization limit without a tenant, and never asks the policy", () => {
    const { organization, policy } = throttlersOf(null);

    expect(organization.skipIf?.(CONTEXT)).toBe(true);
    expect(() => resolve(organization.limit)).toThrow(WITHOUT_TENANT);
    expect(policy.getRpm).not.toHaveBeenCalled();
  });
});

describe("EnvOrganizationRateLimitPolicy", () => {
  it("gives every organization RATE_LIMIT_ORG_DEFAULT_RPM", async () => {
    const policy = new EnvOrganizationRateLimitPolicy(
      envOf({ RATE_LIMIT_ORG_DEFAULT_RPM: 600 })
    );

    await expect(policy.getRpm(ORG_ID)).resolves.toBe(600);
  });
});
