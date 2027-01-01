import { DomainError } from "@/shared/core/errors/domain-error";

/**
 * The organization requires a second factor and the session has none
 * (`tenancy` INV-06). Only members ever see it.
 */
export class MfaRequiredByOrganizationError extends DomainError {
  constructor() {
    super({
      code: "TENANCY.MFA_REQUIRED_BY_ORGANIZATION",
      httpStatus: 403,
      i18nKey: "errors.tenancy.mfa_required_by_organization",
    });
  }
}
