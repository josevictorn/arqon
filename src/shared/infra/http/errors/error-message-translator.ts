import type { ArgumentsHost } from "@nestjs/common";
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
 * Implemented by `NestI18nErrorMessageTranslator` (`src/shared/infra/i18n`).
 */
export abstract class ErrorMessageTranslator {
  abstract translate(message: TranslatableMessage, host: ArgumentsHost): string;
}
