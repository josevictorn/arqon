import type { MailTemplate } from "./mail-template";
import type { MailTemplateCatalog } from "./mail-template-catalog";
import { WEB_PATHS } from "./web-link";

type IamTemplate<Name extends keyof MailTemplateCatalog & `iam.${string}`> =
  MailTemplate<MailTemplateCatalog[Name]>;

export const emailVerification: IamTemplate<"iam.email_verification"> = (
  { expiresAt, recipientName, verificationToken },
  { dateTime, link, text }
) => ({
  action: {
    label: text("emails.iam.email_verification.action"),
    url: link(WEB_PATHS.emailVerification, verificationToken),
  },
  card: {
    details: [
      {
        label: text("emails.common.link_valid_until"),
        value: dateTime(expiresAt),
      },
    ],
  },
  greeting: text("emails.common.greeting", { recipientName }),
  notes: [text("emails.iam.email_verification.not_you")],
  paragraphs: [text("emails.iam.email_verification.body")],
  subject: text("emails.iam.email_verification.subject"),
  title: text("emails.iam.email_verification.title"),
});

export const mfaEmailOtp: IamTemplate<"iam.mfa_email_otp"> = (
  { expiresAt, otpCode, recipientName },
  { dateTime, text }
) => ({
  code: {
    details: [
      {
        label: text("emails.common.valid_until"),
        value: dateTime(expiresAt),
      },
    ],
    value: otpCode,
  },
  greeting: text("emails.common.greeting", { recipientName }),
  notes: [
    text("emails.iam.mfa_email_otp.never_share"),
    text("emails.iam.mfa_email_otp.not_you"),
  ],
  paragraphs: [text("emails.iam.mfa_email_otp.body")],
  // No code here: a locked phone shows the subject.
  subject: text("emails.iam.mfa_email_otp.subject"),
  title: text("emails.iam.mfa_email_otp.title"),
});

export const passwordReset: IamTemplate<"iam.password_reset"> = (
  { expiresAt, recipientName, resetToken },
  { dateTime, link, text }
) => ({
  action: {
    label: text("emails.iam.password_reset.action"),
    url: link(WEB_PATHS.passwordReset, resetToken),
  },
  card: {
    details: [
      {
        label: text("emails.common.link_valid_until"),
        value: dateTime(expiresAt),
      },
    ],
  },
  greeting: text("emails.common.greeting", { recipientName }),
  notes: [text("emails.iam.password_reset.not_you")],
  paragraphs: [text("emails.iam.password_reset.body")],
  subject: text("emails.iam.password_reset.subject"),
  title: text("emails.iam.password_reset.title"),
});

export const accountDeletionRequested: IamTemplate<
  "iam.account_deletion_requested"
> = ({ deletionScheduledFor, recipientName }, { dateTime, link, text }) => ({
  action: {
    label: text("emails.iam.account_deletion_requested.action"),
    url: link(WEB_PATHS.home),
  },
  card: {
    heading: {
      avatar: false,
      status: {
        label: text("emails.iam.account_deletion_requested.status"),
        tone: "danger",
      },
      title: recipientName,
    },
    highlight: {
      label: text("emails.iam.account_deletion_requested.scheduled_for"),
      value: dateTime(deletionScheduledFor),
    },
  },
  greeting: text("emails.common.greeting", { recipientName }),
  notes: [text("emails.iam.account_deletion_requested.irreversible")],
  paragraphs: [
    text("emails.iam.account_deletion_requested.body"),
    text("emails.iam.account_deletion_requested.how_to_cancel"),
  ],
  subject: text("emails.iam.account_deletion_requested.subject"),
  title: text("emails.iam.account_deletion_requested.title"),
});

export const accountDeletionCanceled: IamTemplate<
  "iam.account_deletion_canceled"
> = ({ recipientName }, { text }) => ({
  card: {
    heading: {
      avatar: true,
      status: {
        label: text("emails.iam.account_deletion_canceled.status"),
        tone: "success",
      },
      title: recipientName,
    },
  },
  greeting: text("emails.common.greeting", { recipientName }),
  notes: [text("emails.iam.account_deletion_canceled.not_you")],
  paragraphs: [text("emails.iam.account_deletion_canceled.body")],
  subject: text("emails.iam.account_deletion_canceled.subject"),
  title: text("emails.iam.account_deletion_canceled.title"),
});
