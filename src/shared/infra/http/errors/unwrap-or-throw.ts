import type { DomainError } from "@/shared/core/errors/domain-error";
import type { Either } from "@/shared/core/logic/either";
import { DomainErrorHttpException } from "./domain-error-http.exception";

/**
 * Controller-only bridge from `Either` to HTTP (ADR-0029): returns the
 * `Right` value or throws `DomainErrorHttpException` for a `Left`, which the
 * `GlobalDomainExceptionFilter` renders as Problem Details.
 *
 * @example
 * return UserResponseDto.from(unwrapOrThrow(await this.findUser.execute(cmd)));
 */
export function unwrapOrThrow<R>(result: Either<DomainError, R>): R {
  if (result.isLeft()) {
    throw new DomainErrorHttpException(result.value);
  }
  return result.value;
}
