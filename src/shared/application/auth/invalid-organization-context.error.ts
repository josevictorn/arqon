import { DomainError } from "@/shared/core/errors/domain-error";

/**
 * The organization of the request is not a UUIDv7, or the route and the
 * `X-Organization-Id` header name different ones (ADR-0016).
 */
export class InvalidOrganizationContextError extends DomainError {
  constructor() {
    super({
      code: "TENANCY.INVALID_ORGANIZATION_CONTEXT",
      httpStatus: 400,
      i18nKey: "errors.tenancy.invalid_organization_context",
    });
  }
}
