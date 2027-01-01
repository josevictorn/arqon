import { Injectable } from "@nestjs/common";
import { I18nService } from "nestjs-i18n";
import { EnvService } from "@/shared/infra/config/env.service";
import {
  accountDeletionCanceled,
  accountDeletionRequested,
  emailVerification,
  mfaEmailOtp,
  passwordReset,
} from "./iam.templates";
import { renderLayout } from "./mail-layout";
import type {
  MailTemplate,
  MailTextReader,
  RenderedMail,
} from "./mail-template";
import type {
  MailTemplateCatalog,
  MailTemplateName,
} from "./mail-template-catalog";
import { organizationInvite } from "./tenancy.templates";
import { buildWebLink } from "./web-link";

const TEMPLATES: {
  readonly [Name in MailTemplateName]: MailTemplate<MailTemplateCatalog[Name]>;
} = {
  "iam.account_deletion_canceled": accountDeletionCanceled,
  "iam.account_deletion_requested": accountDeletionRequested,
  "iam.email_verification": emailVerification,
  "iam.mfa_email_otp": mfaEmailOtp,
  "iam.password_reset": passwordReset,
  "tenancy.organization_invite": organizationInvite,
};

export interface RenderMailInput<Name extends MailTemplateName> {
  readonly args: MailTemplateCatalog[Name];
  readonly locale: string;
  readonly template: Name;
}

const PLACEHOLDER = /\{(?<name>\w+)\}/gu;

/** UTC, and it says so: the time zone of the recipient is unknown (ADR-0044). */
const formatDateTime = (lang: string, date: Date): string => {
  const formatted = new Intl.DateTimeFormat(lang, {
    dateStyle: "long",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date);
  return `${formatted} UTC`;
};

/** Builds an e-mail in an explicit language: no HTTP request needed. */
@Injectable()
export class MailTemplateRenderer {
  private readonly appName: string;
  private readonly webUrl: string;

  constructor(
    env: EnvService,
    private readonly i18n: I18nService
  ) {
    this.appName = env.get("APP_NAME");
    this.webUrl = env.get("APP_WEB_URL");
  }

  render<Name extends MailTemplateName>({
    args,
    locale,
    template,
  }: RenderMailInput<Name>): RenderedMail {
    const text = this.textReader(locale);
    // Of the texts found, not `locale`: an unsupported one falls back.
    const lang = text("emails.common.lang");
    const content = TEMPLATES[template](args, {
      dateTime: (date) => formatDateTime(lang, date),
      link: (path, token) => buildWebLink(this.webUrl, path, token),
      text,
    });
    return renderLayout(content, {
      appName: this.appName,
      footer: text("emails.common.footer"),
      lang,
      linkHint: text("emails.common.link_hint"),
    });
  }

  /**
   * Interpolates here, not in `nestjs-i18n`: it resolves `$t(key)` after the
   * interpolation, so the name of a user could pull in another text.
   */
  private textReader(lang: string): MailTextReader {
    return (key, args = {}) => {
      const message: unknown = this.i18n.translate(key, { lang });
      if (typeof message !== "string" || message === key) {
        throw new Error(`The e-mail text "${key}" does not exist.`);
      }
      const values: Readonly<Record<string, string>> = {
        ...args,
        appName: this.appName,
      };
      return message.replace(PLACEHOLDER, (_, name: string) => {
        const value = values[name];
        if (value === undefined) {
          throw new Error(`The e-mail text "${key}" needs "${name}".`);
        }
        return value;
      });
    };
  }
}
