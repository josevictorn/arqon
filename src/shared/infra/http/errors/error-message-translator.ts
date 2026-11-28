import type { ArgumentsHost } from "@nestjs/common";
import { Injectable } from "@nestjs/common";
import type {
  DomainErrorArgs,
  DomainErrorI18nKey,
} from "@/shared/core/errors/domain-error";

export interface TranslatableMessage {
  readonly args: DomainErrorArgs;
  readonly i18nKey: DomainErrorI18nKey;
}

/**
 * Port used by the `GlobalDomainExceptionFilter` to build `detail`.
 * `host` gives access to the request (e.g. `Accept-Language`).
 */
export abstract class ErrorMessageTranslator {
  abstract translate(message: TranslatableMessage, host: ArgumentsHost): string;
}

@Injectable()
export class I18nKeyErrorMessageTranslator extends ErrorMessageTranslator {
  translate(message: TranslatableMessage): string {
    return message.i18nKey;
  }
}
