import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { describe, expect, it, vi } from "vitest";
import {
  type RequestContext,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import type { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import { TooManyRequestsError } from "@/shared/core/errors/common-errors";
import { EnvService } from "@/shared/infra/config/env.service";
import { DomainErrorHttpException } from "@/shared/infra/http/errors/domain-error-http.exception";
import { RateLimit } from "./rate-limit.decorator";
import { RATE_LIMIT_HEADERS, RateLimitGuard } from "./rate-limit.guard";
import { buildRateLimitOptions } from "./rate-limit.options";
import type { ThrottlerStorageRecord } from "./redis-throttler.storage";

const USER_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a01";
const OTHER_USER_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a02";
const ORG_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a03";
const IP = "203.0.113.7";
/** `<throttler>:<sha256 hex>`. */
const HASHED_KEY = /^default:[0-9a-f]{64}$/u;

/** Fixed window in memory, blocking for `blockDuration` like the Redis one. */
class InMemoryStorage implements ThrottlerStorage {
  readonly keys: string[] = [];
  private readonly hits = new Map<string, number>();

  increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number
  ): Promise<ThrottlerStorageRecord> {
    this.keys.push(key);
    const totalHits = (this.hits.get(key) ?? 0) + 1;
    this.hits.set(key, totalHits);
    const isBlocked = totalHits > limit;
    return Promise.resolve({
      isBlocked,
      timeToBlockExpire: isBlocked ? blockDuration / 1000 : 0,
      timeToExpire: ttl / 1000,
      totalHits,
    });
  }
}

class FakeRequestContext extends RequestContextPort {
  constructor(private context: RequestContext | undefined) {
    super();
  }
  current(): RequestContext | undefined {
    return this.context;
  }
  get actor(): RequestContext["actor"] {
    return this.required().actor;
  }
  get correlationId(): string {
    return this.required().correlationId;
  }
  get tenantId(): string | null {
    return this.required().tenantId;
  }
  setActor(actor: RequestContext["actor"]): void {
    this.context = { ...this.required(), actor };
  }
  setTenant(organizationId: string): void {
    this.context = { ...this.required(), tenantId: organizationId };
  }
  private required(): RequestContext {
    if (this.context === undefined) {
      throw new Error("no context");
    }
    return this.context;
  }
}

class FakeLogContext extends LogContextPort {
  readonly set = vi.fn();
}

const anonymous = (tenantId: string | null = null): RequestContext => ({
  actor: {
    actorId: null,
    actorType: "ANONYMOUS",
    ipAddress: IP,
    userAgent: null,
  },
  correlationId: "c-1",
  tenantId,
});

const asUser = (actorId: string): RequestContext => ({
  ...anonymous(),
  actor: { actorId, actorType: "USER", ipAddress: IP, userAgent: null },
});

class Routes {
  defaultLimit(): void {
    // Global limit only.
  }

  @RateLimit({ by: "ip", limit: 2, ttl: "1m" })
  byIp(): void {
    // Route limit per IP.
  }

  @RateLimit({ by: "user", limit: 2, ttl: "1m" })
  byUser(): void {
    // Route limit per user.
  }
}

type RouteName = "defaultLimit" | "byIp" | "byUser";

const fakeReply = () => {
  const headers = new Map<string, string | number>();
  return {
    headers,
    reply: {
      header: (name: string, value: string | number) => {
        headers.set(name, value);
      },
    },
  };
};

const httpContext = (
  route: RouteName,
  { ip = IP, type = "http" }: { ip?: string; type?: string } = {}
) => {
  const { headers, reply } = fakeReply();
  const context = {
    getClass: () => Routes,
    getHandler: () => Routes.prototype[route],
    getType: () => type,
    switchToHttp: () => ({
      getRequest: () => ({ ip }),
      getResponse: () => reply,
    }),
  } as unknown as ExecutionContext;
  return { context, headers };
};

const setup = ({
  context = anonymous(),
  defaultLimit = 100,
  organizationRpm = 1000,
}: {
  context?: RequestContext;
  defaultLimit?: number;
  organizationRpm?: number;
} = {}) => {
  const storage = new InMemoryStorage();
  const requestContext = new FakeRequestContext(context);
  const logContext = new FakeLogContext();
  const policy: OrganizationRateLimitPolicy = {
    getRpm: vi.fn(() => Promise.resolve(organizationRpm)),
  };
  const env = {
    get: (key: string) =>
      ({
        RATE_LIMIT_DEFAULT_LIMIT: defaultLimit,
        RATE_LIMIT_DEFAULT_TTL_MS: 60_000,
      })[key],
  } as unknown as EnvService;
  const guard = new RateLimitGuard(
    buildRateLimitOptions({ env, policy, requestContext, storage }),
    storage,
    new Reflector(),
    requestContext,
    logContext
  );
  return { guard, logContext, policy, requestContext, storage };
};

const blockedError = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(DomainErrorHttpException);
  return (error as DomainErrorHttpException).domainError;
};

describe("RateLimitGuard", () => {
  it("ignores non-HTTP contexts", async () => {
    const { guard, storage } = setup();

    await expect(
      guard.canActivate(httpContext("byIp", { type: "rpc" }).context)
    ).resolves.toBe(true);
    expect(storage.keys).toEqual([]);
  });

  it("sets the draft-06 RateLimit-* headers while under the limit", async () => {
    const { guard } = setup();
    const { context, headers } = httpContext("byIp");

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(Object.fromEntries(headers)).toEqual({
      [RATE_LIMIT_HEADERS.limit]: 2,
      [RATE_LIMIT_HEADERS.remaining]: 1,
      [RATE_LIMIT_HEADERS.reset]: 60,
    });
  });

  it("throws 429 TooManyRequestsError with Retry-After and enriches the canonical log", async () => {
    const { guard, logContext } = setup();
    await guard.canActivate(httpContext("byIp").context);
    await guard.canActivate(httpContext("byIp").context);
    const { context, headers } = httpContext("byIp");

    const error = await blockedError(guard.canActivate(context));

    expect(error).toEqual(new TooManyRequestsError(60));
    expect(headers.get(RATE_LIMIT_HEADERS.retryAfter)).toBe(60);
    expect(headers.get(RATE_LIMIT_HEADERS.remaining)).toBe(0);
    expect(logContext.set).toHaveBeenCalledWith({
      rateLimitScope: "ip",
      rateLimitThrottler: "default",
    });
  });

  it("hashes the tracker: no IP in the counter key, one key per route", async () => {
    const { guard, storage } = setup();

    await guard.canActivate(httpContext("byIp").context);
    await guard.canActivate(httpContext("defaultLimit").context);

    expect(storage.keys).toHaveLength(2);
    expect(new Set(storage.keys).size).toBe(2);
    for (const key of storage.keys) {
      expect(key).toMatch(HASHED_KEY);
      expect(key).not.toContain(IP);
    }
  });

  it("counts IPv6 clients per /64 subnet", async () => {
    const { guard, storage } = setup();

    await guard.canActivate(
      httpContext("byIp", { ip: "2001:db8:1:2::a" }).context
    );
    await guard.canActivate(
      httpContext("byIp", { ip: "2001:db8:1:2::b" }).context
    );

    expect(storage.keys[0]).toBe(storage.keys[1]);
  });

  it("by user: one counter per authenticated user, whatever the IP", async () => {
    const first = setup({ context: asUser(USER_ID) });
    await first.guard.canActivate(
      httpContext("byUser", { ip: "10.0.0.1" }).context
    );
    await first.guard.canActivate(
      httpContext("byUser", { ip: "10.0.0.2" }).context
    );
    first.requestContext.setActor(asUser(OTHER_USER_ID).actor);
    await first.guard.canActivate(httpContext("byUser").context);

    const [userA1, userA2, userB] = first.storage.keys;
    expect(userA1).toBe(userA2);
    expect(userB).not.toBe(userA1);
  });

  it("by user falls back to the IP without an authenticated user", async () => {
    const { guard, logContext } = setup();
    await guard.canActivate(httpContext("byUser").context);
    await guard.canActivate(httpContext("byUser").context);

    await blockedError(guard.canActivate(httpContext("byUser").context));

    expect(logContext.set).toHaveBeenCalledWith(
      expect.objectContaining({ rateLimitScope: "ip" })
    );
  });

  it("limits a tenant request per organization, with one key for every route", async () => {
    const { guard, logContext, policy, storage } = setup({
      context: anonymous(ORG_ID),
      organizationRpm: 2,
    });
    await guard.canActivate(httpContext("byIp").context);
    await guard.canActivate(httpContext("defaultLimit").context);

    const error = await blockedError(
      guard.canActivate(httpContext("defaultLimit").context)
    );

    expect(error.code).toBe("COMMON.TOO_MANY_REQUESTS");
    expect(policy.getRpm).toHaveBeenCalledWith(ORG_ID);
    expect(
      storage.keys.filter((key) => key === `organization:${ORG_ID}`)
    ).toHaveLength(3);
    expect(logContext.set).toHaveBeenCalledWith({
      rateLimitScope: "organization",
      rateLimitThrottler: "organization",
    });
  });

  it("reports the headers of the most restrictive limit", async () => {
    const { guard } = setup({
      context: anonymous(ORG_ID),
      defaultLimit: 100,
      organizationRpm: 5,
    });
    const { context, headers } = httpContext("defaultLimit");

    await guard.canActivate(context);

    expect(headers.get(RATE_LIMIT_HEADERS.limit)).toBe(5);
    expect(headers.get(RATE_LIMIT_HEADERS.remaining)).toBe(4);
  });

  it("skips the organization limit without a tenant", async () => {
    const { guard, policy, storage } = setup();

    await guard.canActivate(httpContext("defaultLimit").context);

    expect(policy.getRpm).not.toHaveBeenCalled();
    expect(storage.keys.every((key) => key.startsWith("default:"))).toBe(true);
  });
});
