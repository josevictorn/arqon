import type { ArgumentsHost } from "@nestjs/common";
import { Injectable } from "@nestjs/common";
import { I18nContext, I18nService } from "nestjs-i18n";
import type { DomainErrorArgs } from "@/shared/core/errors/domain-error";
import {
  ErrorMessageTranslator,
  type TranslatableMessage,
} from "@/shared/infra/http/errors/error-message-translator";
import { FALLBACK_LANGUAGE } from "./i18n-config.module";

/** `null` means "no value": it renders as an empty string, never as `"null"`. */
export const toInterpolationArgs = (
  args: DomainErrorArgs
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(args).map(([name, value]) => [
      name,
      value === null ? "" : String(value),
    ])
  );

@Injectable()
export class NestI18nErrorMessageTranslator extends ErrorMessageTranslator {
  constructor(private readonly i18n: I18nService) {
    super();
  }

  translate(
    { args, i18nKey }: TranslatableMessage,
    host: ArgumentsHost
  ): string {
    const lang = I18nContext.current(host)?.lang ?? FALLBACK_LANGUAGE;
    const detail: unknown = this.i18n.translate(i18nKey, {
      args: toInterpolationArgs(args),
      lang,
    });
    return typeof detail === "string" ? detail : i18nKey;
  }
}
