import { setTimeout as sleep } from "node:timers/promises";
import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  Post,
} from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
  type RequestContext,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import {
  NotAllowedError,
  ResourceNotFoundError,
} from "@/shared/core/errors/common-errors";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { type Either, left, right } from "@/shared/core/logic/either";
import {
  type AuthenticatedUser,
  CurrentUser,
} from "@/shared/infra/auth/current-user.decorator";
import { Public } from "@/shared/infra/auth/public.decorator";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";
import {
  RateLimit,
  SkipRateLimit,
} from "@/shared/infra/http/rate-limit/rate-limit.decorator";
import {
  idParamSchema,
  uuidV7Schema,
} from "@/shared/infra/http/validation/uuid-v7.schema";
import { Resilient } from "@/shared/infra/resilience/resilient.decorator";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";

/** Routes used only by the e2e tests, to keep fake endpoints out of `src/`. */
export const FIXTURES_PREFIX = "__fixtures__";

/** Fake DTO: the OpenAPI schema comes only from Zod (no `@ApiProperty`). */
export const createWidgetSchema = z.object({
  name: z.string().min(3).max(80).describe("Display name of the widget"),
  ownerId: uuidV7Schema,
  quantity: z.int().positive(),
  tags: z
    .array(z.object({ label: z.string().min(1) }))
    .optional()
    .describe("Optional labels"),
});

export class CreateWidgetDto extends createZodDto(createWidgetSchema) {}

class WidgetIdParamDto extends createZodDto(idParamSchema) {}

/** Plays a use case: reads the context through the port, never from the request. */
@Injectable()
class RequestContextProbe {
  constructor(private readonly requestContext: RequestContextPort) {}

  async read(): Promise<RequestContext | null> {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return this.requestContext.current() ?? null;
  }
}

@Public()
@Controller(FIXTURES_PREFIX)
class HttpFixturesController {
  constructor(private readonly probe: RequestContextProbe) {}

  @Get("context")
  readContext(): Promise<RequestContext | null> {
    return this.probe.read();
  }

  @Post("context")
  readContextAfterBody(@Body() _body: unknown): Promise<RequestContext | null> {
    return this.probe.read();
  }

  @Get("users/:id")
  findUser(@Param("id") id: string): { id: string } {
    const result: Either<DomainError, { id: string }> =
      id === "existing"
        ? right({ id })
        : left(new ResourceNotFoundError("User", id));
    return unwrapOrThrow(result);
  }

  @Get("crash")
  crash(): never {
    throw new Error("db password=secret");
  }

  @Post("echo")
  echo(@Body() body: unknown): unknown {
    return body;
  }

  @Post("widgets")
  createWidget(@Body() body: CreateWidgetDto): CreateWidgetDto {
    return body;
  }

  @Get("widgets/:id")
  findWidget(@Param() { id }: WidgetIdParamDto): { id: string } {
    return { id };
  }
}

/** How long `GET items/:id/slow` takes; e2e sets `LOG_SLOW_THRESHOLD_MS` below it. */
export const SLOW_FIXTURE_DELAY_MS = 150;

const itemNoteSchema = z.object({ note: z.string().optional() }).loose();

class ItemNoteDto extends createZodDto(itemNoteSchema) {}

/** Routes of the canonical log e2e (T3.08a). */
@Public()
@Controller(`${FIXTURES_PREFIX}/items`)
class LoggingFixturesController {
  constructor(private readonly logContext: LogContextPort) {}

  /** Plays a use case that enriches the canonical line via `LogContextPort`. */
  @Post(":id")
  create(@Param("id") id: string, @Body() body: ItemNoteDto): { id: string } {
    this.logContext.set({
      itemId: id,
      note: body.note ?? null,
      tags: Array.from({ length: 15 }, (_, index) => `tag-${index}`),
    });
    return { id };
  }

  @Get("forbidden")
  forbidden(): never {
    return unwrapOrThrow(left(new NotAllowedError()));
  }

  @Get(":id")
  find(@Param("id") id: string): { id: string } {
    return { id };
  }

  @Get(":id/slow")
  async findSlowly(@Param("id") id: string): Promise<{ id: string }> {
    await sleep(SLOW_FIXTURE_DELAY_MS);
    return { id };
  }
}

/** Read-only probe collection / key of the tracing e2e: never written. */
export const TRACING_PROBE = "tracing_probe";

/** Route of the tracing e2e (T3.08b): one request through the three stores. */
@Public()
@Controller(`${FIXTURES_PREFIX}/tracing`)
class TracingFixturesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mongo: MongoReadService,
    private readonly redis: RedisService
  ) {}

  @Get("stores")
  async touchStores(): Promise<{ ok: true }> {
    await this.prisma.client.$queryRaw`SELECT 1`;
    await this.mongo.collection(TRACING_PROBE).findOne({});
    await this.redis.client.get(TRACING_PROBE);
    return { ok: true };
  }
}

/** Routes of the rate limit e2e (T3.09). */
@Public()
@Controller(`${FIXTURES_PREFIX}/rate-limit`)
class RateLimitFixturesController {
  @Get("by-ip")
  @RateLimit({ by: "ip", limit: 2, ttl: "1m" })
  byIp(): { ok: true } {
    return { ok: true };
  }

  @Get("single")
  @RateLimit({ by: "ip", limit: 1, ttl: "1m" })
  single(): { ok: true } {
    return { ok: true };
  }

  /** Only the global and the organization limits apply. */
  @Get("tenant")
  tenant(): { ok: true } {
    return { ok: true };
  }
}

/** Routes of the authentication e2e (T5.06a): the only ones that need login. */
@Controller(`${FIXTURES_PREFIX}/auth`)
class AuthFixturesController {
  constructor(private readonly probe: RequestContextProbe) {}

  /** No authentication decorator at all: protected by default. */
  @Get("bare")
  bare(): { ok: true } {
    return { ok: true };
  }

  @Get("me")
  async me(@CurrentUser() user: AuthenticatedUser): Promise<{
    actor: RequestContext["actor"] | undefined;
    user: AuthenticatedUser;
  }> {
    return { actor: (await this.probe.read())?.actor, user };
  }

  @Get("limited")
  @RateLimit({ by: "user", limit: 1, ttl: "1m" })
  limited(): { ok: true } {
    return { ok: true };
  }

  /** Redis is read only by `JwtAuthGuard` here. */
  @Get("unlimited")
  @SkipRateLimit()
  unlimited(): { ok: true } {
    return { ok: true };
  }
}

/** Integration of the fake provider of the resilience e2e (T3.10). */
export const FAKE_PROVIDER_INTEGRATION = "test.fake-provider";

/**
 * Plays an adapter of `src/integrations/`: no retry, and one failed call
 * opens its circuit, so the e2e needs one request to open it.
 */
@Injectable()
export class FakeProviderAdapter {
  calls = 0;

  @Resilient(FAKE_PROVIDER_INTEGRATION, {
    circuitBreaker: { consecutiveFailures: 1 },
    retry: { maxRetries: 0 },
  })
  async charge(
    outcome: "fail" | "ok",
    _signal?: AbortSignal
  ): Promise<{ charged: true }> {
    this.calls += 1;
    await Promise.resolve();
    if (outcome === "fail") {
      throw TransientIntegrationError.fromHttpStatus(503);
    }
    return { charged: true };
  }
}

/** Route of the resilience e2e (T3.10): plays a use case calling the adapter. */
@Public()
@Controller(`${FIXTURES_PREFIX}/resilience`)
class ResilienceFixturesController {
  constructor(private readonly provider: FakeProviderAdapter) {}

  @Get("charge/:outcome")
  charge(@Param("outcome") outcome: string): Promise<{ charged: true }> {
    return this.provider.charge(outcome === "fail" ? "fail" : "ok");
  }
}

/** Header that plays `X-Organization-Id` until the guards of T5.06 exist. */
export const TEST_TENANT_HEADER = "x-organization-id";

/**
 * Plays `TenantContextGuard` (T5.06) for the e2e: an `onRequest` hook, after
 * the one that opens the `RequestContext`, so the tenant is set before any
 * guard runs. Pass it as `createHttpTestApp(…, { configureApp })`.
 */
export const setTenantFromTestHeader = (app: NestFastifyApplication): void => {
  const requestContext = app.get(RequestContextPort);
  app
    .getHttpAdapter()
    .getInstance()
    .addHook("onRequest", (request, _reply, done) => {
      const tenantId = request.headers[TEST_TENANT_HEADER];
      if (typeof tenantId === "string") {
        requestContext.setTenant(tenantId);
      }
      done();
    });
};

/** `OrganizationRateLimitPolicy` with the same RPM for every organization. */
export const fixedOrganizationRpm = (
  rpm: number
): OrganizationRateLimitPolicy => ({
  getRpm: () => Promise.resolve(rpm),
});

@Module({
  controllers: [
    AuthFixturesController,
    HttpFixturesController,
    LoggingFixturesController,
    RateLimitFixturesController,
    ResilienceFixturesController,
    TracingFixturesController,
  ],
  providers: [FakeProviderAdapter, RequestContextProbe],
})
export class HttpFixturesModule {}
