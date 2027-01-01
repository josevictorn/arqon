import { Injectable } from "@nestjs/common";
import {
  createTransport,
  type SMTPSentMessageInfo,
  type SMTPTransportOptions,
  type Transporter,
} from "nodemailer";
import {
  MailGateway,
  MailRejectedError,
  type SendMailInput,
} from "@/integrations/mail/contracts/mail.gateway";
import { MailTemplateRenderer } from "@/integrations/mail/templates/mail-template.renderer";
import { type Either, left, right } from "@/shared/core/logic/either";
import { EnvService } from "@/shared/infra/config/env.service";
import { Resilient } from "@/shared/infra/resilience/resilient.decorator";
import { SmtpAclMapper } from "./smtp-acl.mapper";

/** Below the 5 s of the policy, which also cancels the attempt by `signal`. */
const STEP_TIMEOUT_MS = 4000;

const transportOptions = (env: EnvService): SMTPTransportOptions => {
  const user = env.get("SMTP_USER");
  const pass = env.get("SMTP_PASSWORD");
  const secure = env.get("SMTP_SECURE");
  return {
    connectionTimeout: STEP_TIMEOUT_MS,
    greetingTimeout: STEP_TIMEOUT_MS,
    host: env.get("SMTP_HOST"),
    port: env.get("SMTP_PORT"),
    secure,
    socketTimeout: STEP_TIMEOUT_MS,
    ...(user !== undefined &&
      pass !== undefined && {
        auth: { pass, user },
        // The password never goes over a plain connection.
        requireTLS: !secure,
      }),
  };
};

/** `MailGateway` over any SMTP server (T5.03a). */
@Injectable()
export class NodemailerAdapter extends MailGateway {
  private readonly from: string;
  private readonly transport: Transporter<SMTPSentMessageInfo>;

  constructor(
    env: EnvService,
    private readonly renderer: MailTemplateRenderer
  ) {
    super();
    this.from = env.get("MAIL_FROM");
    this.transport = createTransport(transportOptions(env));
  }

  @Resilient("mail.smtp")
  async send(
    input: SendMailInput,
    signal?: AbortSignal
  ): Promise<Either<MailRejectedError, void>> {
    const { html, subject, text } = this.renderer.render(input);
    try {
      await this.transport.sendMail({
        disableFileAccess: true,
        disableUrlAccess: true,
        from: this.from,
        html,
        subject,
        text,
        // An object: a string would be parsed as a list of addresses.
        to: { address: input.to, name: "" },
        ...(signal !== undefined && { signal }),
      });
      return right(undefined);
    } catch (error) {
      if (SmtpAclMapper.isRejection(error)) {
        return left(new MailRejectedError());
      }
      throw SmtpAclMapper.toException(error);
    }
  }
}
