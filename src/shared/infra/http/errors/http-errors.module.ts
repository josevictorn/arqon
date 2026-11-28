import { Module } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { I18nConfigModule } from "@/shared/infra/i18n/i18n-config.module";
import { NestI18nErrorMessageTranslator } from "@/shared/infra/i18n/nest-i18n-error-message-translator";
import { ErrorMessageTranslator } from "./error-message-translator";
import { GlobalDomainExceptionFilter } from "./global-domain-exception.filter";

@Module({
  exports: [ErrorMessageTranslator],
  imports: [I18nConfigModule],
  providers: [
    {
      provide: ErrorMessageTranslator,
      useClass: NestI18nErrorMessageTranslator,
    },
    { provide: APP_FILTER, useClass: GlobalDomainExceptionFilter },
  ],
})
export class HttpErrorsModule {}
