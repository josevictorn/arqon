import { DomainError } from "./domain-error";

/** The requested resource does not exist (or is not visible to the caller's tenant). */
export class ResourceNotFoundError extends DomainError {
  constructor(resource: string, id: string) {
    super({
      args: { id, resource },
      code: "COMMON.RESOURCE_NOT_FOUND",
      httpStatus: 404,
      i18nKey: "errors.common.resource_not_found",
    });
  }
}

/** No route matches the request method and path (ADR-0029). */
export class RouteNotFoundError extends DomainError {
  constructor() {
    super({
      code: "COMMON.ROUTE_NOT_FOUND",
      httpStatus: 404,
      i18nKey: "errors.common.route_not_found",
    });
  }
}

/**
 * The request does not match the DTO contract (body, query or params).
 * Always `400`; a business rule that rejects a well-formed value is `422` (ADR-0029).
 */
export class ValidationFailedError extends DomainError {
  constructor() {
    super({
      code: "COMMON.VALIDATION_FAILED",
      httpStatus: 400,
      i18nKey: "errors.common.validation_failed",
    });
  }
}

/**
 * The request has no valid credentials. The same for a missing, invalid or
 * expired token: the response never tells which one (ADR-0042).
 */
export class UnauthenticatedError extends DomainError {
  constructor() {
    super({
      code: "COMMON.UNAUTHENTICATED",
      httpStatus: 401,
      i18nKey: "errors.common.unauthenticated",
    });
  }
}

/** The actor is not allowed to perform the action. */
export class NotAllowedError extends DomainError {
  constructor() {
    super({
      code: "COMMON.NOT_ALLOWED",
      httpStatus: 403,
      i18nKey: "errors.common.not_allowed",
    });
  }
}

/** The value is not a valid UUIDv7 (malformed or another UUID version). */
export class InvalidUniqueEntityIdError extends DomainError {
  constructor(value: string) {
    super({
      args: { value },
      code: "COMMON.INVALID_ID",
      httpStatus: 422,
      i18nKey: "errors.common.invalid_id",
    });
  }
}

/** The Integration Event name does not follow `<context>.<aggregate>.<action>.v<N>`. */
export class InvalidEventNameError extends DomainError {
  constructor(value: string) {
    super({
      args: { value },
      code: "COMMON.INVALID_EVENT_NAME",
      httpStatus: 422,
      i18nKey: "errors.common.invalid_event_name",
    });
  }
}

/** Optimistic concurrency conflict: the aggregate version changed since it was read. */
export class ConcurrencyError extends DomainError {
  constructor(resource: string, id: string) {
    super({
      args: { id, resource },
      code: "COMMON.CONCURRENCY_CONFLICT",
      httpStatus: 409,
      i18nKey: "errors.common.concurrency_conflict",
    });
  }
}

/**
 * Another operation holds the distributed lock of the resource (T3.07). No
 * `args` on purpose: lock keys are internal and must not reach the response.
 */
export class LockNotAcquiredError extends DomainError {
  constructor() {
    super({
      code: "COMMON.LOCK_NOT_ACQUIRED",
      httpStatus: 409,
      i18nKey: "errors.common.lock_not_acquired",
    });
  }
}

/**
 * The caller exceeded a rate limit (T3.09): per IP, user or organization.
 * `retryAfterSeconds` is also sent in the `Retry-After` header.
 */
export class TooManyRequestsError extends DomainError {
  constructor(readonly retryAfterSeconds: number) {
    super({
      args: { retryAfterSeconds },
      code: "COMMON.TOO_MANY_REQUESTS",
      httpStatus: 429,
      i18nKey: "errors.common.too_many_requests",
    });
  }
}
