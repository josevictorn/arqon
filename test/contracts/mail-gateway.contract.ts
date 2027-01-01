import { beforeEach, describe, expect, it } from "vitest";
import {
  type MailGateway,
  MailRejectedError,
  type SendMailInput,
} from "@/integrations/mail/contracts/mail.gateway";

export interface MailContractSetup {
  /** How many messages reached the address. */
  readonly countOf: (address: string) => number;
  readonly mail: MailGateway;
  /** From now on, every message to the address is refused for good. */
  readonly refuse: (address: string) => void;
}

const ADDRESS = "ana@acme.test";

const messageTo = (to: string, locale = "en"): SendMailInput => ({
  args: { recipientName: "Ana" },
  locale,
  template: "iam.account_deletion_canceled",
  to,
});

/**
 * Shared behaviour of every `MailGateway` (T5.03a): runs against the
 * `NodemailerAdapter` (local SMTP server) and the `FakeMail`, so the fake
 * cannot drift.
 */
export const describeMailGatewayContract = (
  name: string,
  setup: () => MailContractSetup
): void => {
  describe(`${name} — MailGateway contract`, () => {
    let context: MailContractSetup;

    beforeEach(() => {
      context = setup();
    });

    it("delivers the message to its address only", async () => {
      const result = await context.mail.send(messageTo(ADDRESS));

      expect(result.isRight()).toBe(true);
      expect(context.countOf(ADDRESS)).toBe(1);
      expect(context.countOf("other@acme.test")).toBe(0);
    });

    it("sends the same message again when asked twice", async () => {
      await context.mail.send(messageTo(ADDRESS));
      await context.mail.send(messageTo(ADDRESS));

      expect(context.countOf(ADDRESS)).toBe(2);
    });

    it("accepts a language without texts", async () => {
      const result = await context.mail.send(messageTo(ADDRESS, "fr"));

      expect(result.isRight()).toBe(true);
    });

    it("returns MailRejectedError for a refused address", async () => {
      context.refuse(ADDRESS);

      const result = await context.mail.send(messageTo(ADDRESS));

      expect(result.value).toBeInstanceOf(MailRejectedError);
      expect(context.countOf(ADDRESS)).toBe(0);
    });
  });
};
