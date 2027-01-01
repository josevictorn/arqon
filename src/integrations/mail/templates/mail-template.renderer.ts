import { Injectable } from "@nestjs/common";
import { I18nService } from "nestjs-i18n";
import type { SendMailInput } from "@/integrations/mail/contracts/mail.gateway";
import type {
  MailTemplate,
  MailTextReader,
  RenderedMail,
} from "./mail-template";
import type {
  MailTemplateCatalog,
  MailTemplateName,
} from "./mail-template-catalog";
import { systemTestMessage } from "./system-test-message.template";

const TEMPLATES: {
  readonly [Name in MailTemplateName]: MailTemplate<MailTemplateCatalog[Name]>;
} = {
  "system.test_message": systemTestMessage,
};

const PLACEHOLDER = /\{(?<name>\w+)\}/gu;

/** Builds an e-mail in an explicit language: no HTTP request needed. */
@Injectable()
export class MailTemplateRenderer {
  constructor(private readonly i18n: I18nService) {}

  render<Name extends MailTemplateName>({
    args,
    locale,
    template,
  }: Pick<SendMailInput<Name>, "args" | "locale" | "template">): RenderedMail {
    return TEMPLATES[template](args, this.textReader(locale));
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
      return message.replace(PLACEHOLDER, (_, name: string) => {
        const value = args[name];
        if (value === undefined) {
          throw new Error(`The e-mail text "${key}" needs "${name}".`);
        }
        return value;
      });
    };
  }
}
