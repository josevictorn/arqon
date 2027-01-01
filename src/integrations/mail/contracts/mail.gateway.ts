import type {
  MailTemplateCatalog,
  MailTemplateName,
} from "@/integrations/mail/templates/mail-template-catalog";
import { DomainError } from "@/shared/core/errors/domain-error";
import type { Either } from "@/shared/core/logic/either";

/** One e-mail to one address; `args` is the one of the chosen `template`. */
export type SendMailInput<Name extends MailTemplateName = MailTemplateName> = {
  readonly [Template in Name]: {
    readonly args: MailTemplateCatalog[Template];
    /** Language of the recipient; one without texts falls back to `en`. */
    readonly locale: string;
    readonly template: Template;
    /** A single address, with no display name. */
    readonly to: string;
  };
}[Name];

/**
 * The mail server refused the message for good (SMTP `5xx`): unknown address,
 * message too large... It carries no address, subject or argument (ADR-0044).
 */
export class MailRejectedError extends DomainError {
  constructor() {
    super({
      code: "MAIL.REJECTED",
      httpStatus: 422,
      i18nKey: "errors.mail.rejected",
    });
  }
}

/**
 * The mail server refused our credentials. A configuration failure, not a
 * business one, so it is not a `DomainError` and answers `500` (ADR-0044).
 */
export class MailAuthenticationError extends Error {
  constructor(reason: string) {
    super(`The mail server refused the credentials (${reason}).`);
    this.name = "MailAuthenticationError";
  }
}

/** Transactional e-mails from a typed catalog of templates (ADR-0044). */
export abstract class MailGateway {
  /**
   * Returns once the mail server accepted the message. It may send twice: a
   * timeout after the server accepted the message is retried.
   */
  abstract send(
    input: SendMailInput,
    signal?: AbortSignal
  ): Promise<Either<MailRejectedError, void>>;
}
