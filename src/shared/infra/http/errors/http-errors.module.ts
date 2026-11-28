import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import {
  ErrorMessageTranslator,
  I18nKeyErrorMessageTranslator,
} from "./error-message-translator";
import { GlobalDomainExceptionFilter } from "./global-domain-exception.filter";

@Module({
  exports: [ErrorMessageTranslator],
  providers: [
    {
      provide: ErrorMessageTranslator,
      useClass: I18nKeyErrorMessageTranslator,
    },
    { provide: APP_FILTER, useClass: GlobalDomainExceptionFilter },
  ],
})
export class HttpErrorsModule {}
