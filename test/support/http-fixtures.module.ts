import { Body, Controller, Get, Module, Param, Post } from "@nestjs/common";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { ResourceNotFoundError } from "@/shared/core/errors/common-errors";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { type Either, left, right } from "@/shared/core/logic/either";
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

@Controller(FIXTURES_PREFIX)
class HttpFixturesController {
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

@Module({ controllers: [HttpFixturesController] })
export class HttpFixturesModule {}
