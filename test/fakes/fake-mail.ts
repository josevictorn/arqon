import {
  MailGateway,
  MailRejectedError,
  type SendMailInput,
} from "@/integrations/mail/contracts/mail.gateway";
import { type Either, left, right } from "@/shared/core/logic/either";

/**
 * `MailGateway` in memory (T5.03a): `sent` keeps the accepted messages, in
 * order. Behaviour proved by `test/contracts/mail-gateway.contract.ts`.
 */
export class FakeMail extends MailGateway {
  readonly sent: SendMailInput[] = [];
  private readonly refusedAddresses = new Set<string>();

  /** From now on, every message to the address is refused for good. */
  refuse(address: string): void {
    this.refusedAddresses.add(address);
  }

  send(input: SendMailInput): Promise<Either<MailRejectedError, void>> {
    if (this.refusedAddresses.has(input.to)) {
      return Promise.resolve(left(new MailRejectedError()));
    }
    this.sent.push(input);
    return Promise.resolve(right(undefined));
  }
}
