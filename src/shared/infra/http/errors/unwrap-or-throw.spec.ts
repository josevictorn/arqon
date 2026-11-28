import { describe, expect, it } from "vitest";
import { ResourceNotFoundError } from "@/shared/core/errors/common-errors";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { type Either, left, right } from "@/shared/core/logic/either";
import { DomainErrorHttpException } from "./domain-error-http.exception";
import { unwrapOrThrow } from "./unwrap-or-throw";

describe("unwrapOrThrow", () => {
  it("returns the Right value", () => {
    const result: Either<DomainError, { id: string }> = right({ id: "u-1" });

    expect(unwrapOrThrow(result)).toEqual({ id: "u-1" });
  });

  it("throws DomainErrorHttpException wrapping the Left DomainError", () => {
    const domainError = new ResourceNotFoundError("User", "u-1");

    let thrown: unknown;
    try {
      unwrapOrThrow(left(domainError));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(DomainErrorHttpException);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as DomainErrorHttpException).domainError).toBe(domainError);
    expect((thrown as DomainErrorHttpException).name).toBe(
      "DomainErrorHttpException"
    );
    expect((thrown as DomainErrorHttpException).message).toBe(
      "COMMON.RESOURCE_NOT_FOUND"
    );
  });
});
