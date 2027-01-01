import { describe, expect, it } from "vitest";
import {
  ConcurrencyError,
  InvalidEventNameError,
  InvalidUniqueEntityIdError,
  LockNotAcquiredError,
  NotAllowedError,
  ResourceNotFoundError,
  RouteNotFoundError,
  TooManyRequestsError,
  UnauthenticatedError,
  ValidationFailedError,
} from "./common-errors";
import { DomainError } from "./domain-error";

const fieldsOf = (error: DomainError) => ({
  args: error.args,
  code: error.code,
  httpStatus: error.httpStatus,
  i18nKey: error.i18nKey,
});

describe("common errors", () => {
  it("ResourceNotFoundError is a 404 with resource and id in args", () => {
    const error = new ResourceNotFoundError(
      "User",
      "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"
    );

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: { id: "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", resource: "User" },
      code: "COMMON.RESOURCE_NOT_FOUND",
      httpStatus: 404,
      i18nKey: "errors.common.resource_not_found",
    });
  });

  it("RouteNotFoundError is a 404 without args", () => {
    const error = new RouteNotFoundError();

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: {},
      code: "COMMON.ROUTE_NOT_FOUND",
      httpStatus: 404,
      i18nKey: "errors.common.route_not_found",
    });
  });

  it("ValidationFailedError is a 400 without args", () => {
    const error = new ValidationFailedError();

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: {},
      code: "COMMON.VALIDATION_FAILED",
      httpStatus: 400,
      i18nKey: "errors.common.validation_failed",
    });
  });

  it("UnauthenticatedError is a 401 without args", () => {
    const error = new UnauthenticatedError();

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: {},
      code: "COMMON.UNAUTHENTICATED",
      httpStatus: 401,
      i18nKey: "errors.common.unauthenticated",
    });
  });

  it("NotAllowedError is a 403 without args", () => {
    const error = new NotAllowedError();

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: {},
      code: "COMMON.NOT_ALLOWED",
      httpStatus: 403,
      i18nKey: "errors.common.not_allowed",
    });
  });

  it("InvalidUniqueEntityIdError is a 422 with the rejected value in args", () => {
    const error = new InvalidUniqueEntityIdError("abc");

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: { value: "abc" },
      code: "COMMON.INVALID_ID",
      httpStatus: 422,
      i18nKey: "errors.common.invalid_id",
    });
  });

  it("InvalidEventNameError is a 422 with the rejected value in args", () => {
    const error = new InvalidEventNameError("BillingInvoicePaid");

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: { value: "BillingInvoicePaid" },
      code: "COMMON.INVALID_EVENT_NAME",
      httpStatus: 422,
      i18nKey: "errors.common.invalid_event_name",
    });
  });

  it("ConcurrencyError is a 409 with resource and id in args", () => {
    const error = new ConcurrencyError("Organization", "org-1");

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: { id: "org-1", resource: "Organization" },
      code: "COMMON.CONCURRENCY_CONFLICT",
      httpStatus: 409,
      i18nKey: "errors.common.concurrency_conflict",
    });
  });

  it("LockNotAcquiredError is a 409 without args", () => {
    const error = new LockNotAcquiredError();

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: {},
      code: "COMMON.LOCK_NOT_ACQUIRED",
      httpStatus: 409,
      i18nKey: "errors.common.lock_not_acquired",
    });
  });

  it("TooManyRequestsError is a 429 with retryAfterSeconds in args", () => {
    const error = new TooManyRequestsError(42);

    expect(error).toBeInstanceOf(DomainError);
    expect(fieldsOf(error)).toEqual({
      args: { retryAfterSeconds: 42 },
      code: "COMMON.TOO_MANY_REQUESTS",
      httpStatus: 429,
      i18nKey: "errors.common.too_many_requests",
    });
  });
});
