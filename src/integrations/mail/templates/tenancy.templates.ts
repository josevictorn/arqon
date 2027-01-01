import type { MailTemplate } from "./mail-template";
import type { MailTemplateCatalog } from "./mail-template-catalog";
import { WEB_PATHS } from "./web-link";

/** The event carries no name of who was invited, nor of who invited. */
export const organizationInvite: MailTemplate<
  MailTemplateCatalog["tenancy.organization_invite"]
> = (
  { expiresAt, inviteToken, organizationName },
  { dateTime, link, text }
) => ({
  action: {
    label: text("emails.tenancy.organization_invite.action"),
    url: link(WEB_PATHS.organizationInvite, inviteToken),
  },
  card: {
    details: [
      {
        label: text("emails.common.link_valid_until"),
        value: dateTime(expiresAt),
      },
    ],
    heading: { avatar: true, title: organizationName },
  },
  greeting: text("emails.common.greeting_without_name"),
  notes: [text("emails.tenancy.organization_invite.not_you")],
  paragraphs: [
    text("emails.tenancy.organization_invite.body", { organizationName }),
  ],
  subject: text("emails.tenancy.organization_invite.subject", {
    organizationName,
  }),
  title: text("emails.tenancy.organization_invite.title"),
});
