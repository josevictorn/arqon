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
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import {
  type RequestContext,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import {
  NotAllowedError,
  ResourceNotFoundError,
} from "@/shared/core/errors/common-errors";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { type Either, left, right } from "@/shared/core/logic/either";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";
import {
  idParamSchema,
  uuidV7Schema,
} from "@/shared/infra/http/validation/uuid-v7.schema";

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

@Module({
  controllers: [
    HttpFixturesController,
    LoggingFixturesController,
    TracingFixturesController,
  ],
  providers: [RequestContextProbe],
})
export class HttpFixturesModule {}
