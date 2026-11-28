import { Body, Controller, Get, Module, Param, Post } from "@nestjs/common";
import { ResourceNotFoundError } from "@/shared/core/errors/common-errors";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { type Either, left, right } from "@/shared/core/logic/either";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";

/** Routes used only by the e2e tests, to keep fake endpoints out of `src/`. */
export const FIXTURES_PREFIX = "__fixtures__";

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
}

@Module({ controllers: [HttpFixturesController] })
export class HttpFixturesModule {}
