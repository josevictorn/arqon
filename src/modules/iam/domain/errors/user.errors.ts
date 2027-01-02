import { DomainError } from "@/shared/core/errors/domain-error";

/*
 * None of these errors carries the refused value in `args`: an e-mail or a
 * password must not reach responses or logs.
 */

/** Malformed, longer than 254 characters, or in the reserved `deleted.invalid` domain. */
export class InvalidEmailError extends DomainError {
  constructor() {
    super({
      code: "IAM.INVALID_EMAIL",
      httpStatus: 422,
      i18nKey: "errors.iam.invalid_email",
    });
  }
}

/** Shorter than 2 or longer than 120 characters after `trim`. */
export class InvalidUserNameError extends DomainError {
  constructor() {
    super({
      code: "IAM.INVALID_USER_NAME",
      httpStatus: 422,
      i18nKey: "errors.iam.invalid_user_name",
    });
  }
}

/** The password does not satisfy the policy (INV-02). */
export class WeakPasswordError extends DomainError {
  constructor() {
    super({
      code: "IAM.WEAK_PASSWORD",
      httpStatus: 422,
      i18nKey: "errors.iam.weak_password",
    });
  }
}

/** The language is not one the platform is translated to. */
export class UnsupportedLocaleError extends DomainError {
  constructor() {
    super({
      code: "IAM.UNSUPPORTED_LOCALE",
      httpStatus: 422,
      i18nKey: "errors.iam.unsupported_locale",
    });
  }
}

/** Another account that is not anonymized uses the e-mail (INV-01). */
export class EmailAlreadyInUseError extends DomainError {
  constructor() {
    super({
      code: "IAM.EMAIL_ALREADY_IN_USE",
      httpStatus: 409,
      i18nKey: "errors.iam.email_already_in_use",
    });
  }
}

/** The account state does not allow the transition (INV-19). */
export class InvalidAccountStateError extends DomainError {
  constructor() {
    super({
      code: "IAM.INVALID_ACCOUNT_STATE",
      httpStatus: 409,
      i18nKey: "errors.iam.invalid_account_state",
    });
  }
}

/** MFA is already active (INV-12). */
export class MfaAlreadyEnabledError extends DomainError {
  constructor() {
    super({
      code: "IAM.MFA_ALREADY_ENABLED",
      httpStatus: 409,
      i18nKey: "errors.iam.mfa_already_enabled",
    });
  }
}

/** MFA is not active (INV-12). */
export class MfaNotEnabledError extends DomainError {
  constructor() {
    super({
      code: "IAM.MFA_NOT_ENABLED",
      httpStatus: 400,
      i18nKey: "errors.iam.mfa_not_enabled",
    });
  }
}
