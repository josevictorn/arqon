import { createHash } from "node:crypto";
import { type ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  normalizeIp,
  ThrottlerGuard,
  type ThrottlerModuleOptions,
  type ThrottlerRequest,
  type ThrottlerStorage,
} from "@nestjs/throttler";
import type { FastifyReply, FastifyRequest } from "fastify";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { TooManyRequestsError } from "@/shared/core/errors/common-errors";
import { left } from "@/shared/core/logic/either";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";
import {
  DEFAULT_RATE_LIMIT_BY,
  DEFAULT_THROTTLER,
  ORGANIZATION_THROTTLER,
  RATE_LIMIT_BY_METADATA,
  type RateLimitBy,
} from "./rate-limit.decorator";

/**
 * draft-ietf-httpapi-ratelimit-headers-06: one field each, `Reset` in seconds
 * from now (the -07+ drafts merge them into `RateLimit`/`RateLimit-Policy`).
 */
export const RATE_LIMIT_HEADERS = {
  limit: "RateLimit-Limit",
  remaining: "RateLimit-Remaining",
  reset: "RateLimit-Reset",
  retryAfter: "Retry-After",
} as const;

/** Who a counter belongs to, as logged on a `429`. */
export type RateLimitScope = RateLimitBy | "organization";

interface Tracker {
  readonly id: string;
  readonly scope: RateLimitScope;
}

interface Quota {
  readonly limit: number;
  readonly remaining: number;
  readonly resetSeconds: number;
}

/** Counter keys carry no raw IP or user id. */
export const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/**
 * Global guard of the rate limit (T3.09), over `@nestjs/throttler` with the
 * Redis storage. Per throttler it picks the counter key, sets the
 * `RateLimit-*` headers of the most restrictive limit and, over a limit,
 * answers `429 COMMON.TOO_MANY_REQUESTS` (Problem Details) with `Retry-After`.
 *
 * It reads the tenant and the user from `RequestContextPort`, so it must run
 * **after** the guards that resolve them (T5.06):
 * `JwtAuthGuard` → `TenantContextGuard` → `RateLimitGuard`.
 */
@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  /** `remaining` already in the headers of each request. */
  private readonly reported = new WeakMap<object, number>();

  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage,
    reflector: Reflector,
    private readonly requestContext: RequestContextPort,
    private readonly logContext: LogContextPort
  ) {
    super(options, storage, reflector);
  }

  /** Only HTTP: event consumers and jobs are not rate limited here. */
  protected override shouldSkip(context: ExecutionContext): Promise<boolean> {
    return Promise.resolve(context.getType() !== "http");
  }

  protected override async handleRequest({
    blockDuration,
    context,
    limit,
    throttler,
    ttl,
  }: ThrottlerRequest): Promise<boolean> {
    const name = throttler.name ?? DEFAULT_THROTTLER;
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const tracker = this.trackerOf(name, context, request);

    const record = await this.storageService.increment(
      this.keyOf(name, context, tracker),
      ttl,
      limit,
      blockDuration,
      name
    );

    if (record.isBlocked) {
      const retryAfterSeconds = Math.max(1, record.timeToBlockExpire);
      this.report(request, reply, {
        limit,
        remaining: 0,
        resetSeconds: retryAfterSeconds,
      });
      reply.header(RATE_LIMIT_HEADERS.retryAfter, retryAfterSeconds);
      this.logContext.set({
        rateLimitScope: tracker.scope,
        rateLimitThrottler: name,
      });
      unwrapOrThrow(left(new TooManyRequestsError(retryAfterSeconds)));
    }
    this.report(request, reply, {
      limit,
      remaining: Math.max(0, limit - record.totalHits),
      resetSeconds: record.timeToExpire,
    });
    return true;
  }

  private trackerOf(
    name: string,
    context: ExecutionContext,
    request: FastifyRequest
  ): Tracker {
    const current = this.requestContext.current();
    if (name === ORGANIZATION_THROTTLER) {
      // `skipIf` already ensured there is a tenant.
      return { id: current?.tenantId ?? "", scope: "organization" };
    }
    const by =
      this.reflector.getAllAndOverride<RateLimitBy | undefined>(
        RATE_LIMIT_BY_METADATA,
        [context.getHandler(), context.getClass()]
      ) ?? DEFAULT_RATE_LIMIT_BY;
    const actor = current?.actor;
    if (by === "user" && actor?.actorType === "USER" && actor.actorId) {
      return { id: actor.actorId, scope: "user" };
    }
    // `request.ip` already honours TRUST_PROXY; IPv6 counts per /64 subnet.
    return {
      id: normalizeIp(request.ip, this.ipv6SubnetPrefix),
      scope: "ip",
    };
  }

  /**
   * Organization: one counter per tenant for every route (it is the plan's
   * RPM). Otherwise one per route and tracker, hashed so no IP sits in Redis.
   */
  private keyOf(
    name: string,
    context: ExecutionContext,
    { id, scope }: Tracker
  ): string {
    if (scope === "organization") {
      return `${name}:${id}`;
    }
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    return `${name}:${sha256(`${route}:${scope}:${id}`)}`;
  }

  /** Keeps the headers of the limit with the fewest requests left. */
  private report(request: object, reply: FastifyReply, quota: Quota): void {
    const previous = this.reported.get(request);
    if (previous !== undefined && previous < quota.remaining) {
      return;
    }
    this.reported.set(request, quota.remaining);
    reply.header(RATE_LIMIT_HEADERS.limit, quota.limit);
    reply.header(RATE_LIMIT_HEADERS.remaining, quota.remaining);
    reply.header(RATE_LIMIT_HEADERS.reset, quota.resetSeconds);
  }
}
