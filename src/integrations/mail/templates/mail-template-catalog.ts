/** Arguments of each e-mail: a missing one is a compile error (ADR-0044). */
export interface MailTemplateCatalog {
  readonly "iam.account_deletion_canceled": {
    readonly recipientName: string;
  };
  readonly "iam.account_deletion_requested": {
    readonly deletionScheduledFor: Date;
    readonly recipientName: string;
  };
  readonly "iam.email_verification": {
    readonly expiresAt: Date;
    readonly recipientName: string;
    readonly verificationToken: string;
  };
  readonly "iam.mfa_email_otp": {
    readonly expiresAt: Date;
    readonly otpCode: string;
    readonly recipientName: string;
  };
  readonly "iam.password_reset": {
    readonly expiresAt: Date;
    readonly recipientName: string;
    readonly resetToken: string;
  };
  readonly "tenancy.organization_invite": {
    readonly expiresAt: Date;
    readonly inviteToken: string;
    readonly organizationName: string;
  };
}

export type MailTemplateName = keyof MailTemplateCatalog;
