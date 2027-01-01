import { Module } from "@nestjs/common";
import { I18nConfigModule } from "@/shared/infra/i18n/i18n-config.module";
import { MailGateway } from "./contracts/mail.gateway";
import { NodemailerAdapter } from "./providers/smtp/nodemailer.adapter";
import { MailTemplateRenderer } from "./templates/mail-template.renderer";

/**
 * Transactional e-mail (T5.03a). Not global: the module that needs the gateway
 * imports it. Needs `EnvModule` and `ResilienceModule`.
 */
@Module({
  exports: [MailGateway],
  imports: [I18nConfigModule],
  providers: [
    MailTemplateRenderer,
    { provide: MailGateway, useClass: NodemailerAdapter },
  ],
})
export class MailIntegrationModule {}
