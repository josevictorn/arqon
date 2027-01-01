import { DomainError } from "@/shared/core/errors/domain-error";

/**
 * The user is not a member of the organization (`tenancy` INV-05). The same
 * when it does not exist: the response never tells which ids are real.
 */
export class NotAMemberOfOrganizationError extends DomainError {
  constructor() {
    super({
      code: "TENANCY.NOT_A_MEMBER_OF_ORGANIZATION",
      httpStatus: 403,
      i18nKey: "errors.tenancy.not_a_member_of_organization",
    });
  }
}
