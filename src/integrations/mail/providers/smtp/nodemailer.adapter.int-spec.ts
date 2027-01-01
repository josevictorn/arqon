import { randomUUID } from "node:crypto";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MailTemplateRenderer } from "@/integrations/mail/templates/mail-template.renderer";
import { EnvService } from "@/shared/infra/config/env.service";
import {
  InvalidEnvError,
  parseProcessEnv,
} from "@/shared/infra/config/load-env";
import { I18nConfigModule } from "@/shared/infra/i18n/i18n-config.module";
import { NodemailerAdapter } from "./nodemailer.adapter";

interface MailpitMessage {
  readonly From: { readonly Address: string; readonly Name: string };
  readonly HTML: string;
  readonly ID: string;
  readonly Subject: string;
  readonly Text: string;
  readonly To: readonly { readonly Address: string }[];
}

const DEFAULT_MAILPIT_PORT = "8025";

const mailpitUrl = (path: string): string =>
  `http://localhost:${process.env.MAILPIT_UI_PORT ?? DEFAULT_MAILPIT_PORT}/api/v1/${path}`;

const getJson = async <T>(path: string): Promise<T> => {
  const response = await fetch(mailpitUrl(path));
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};

/** The only message of an address no other test uses. */
const messageTo = async (address: string): Promise<MailpitMessage> => {
  const query = encodeURIComponent(`to:"${address}"`);
  const { messages } = await getJson<{ messages: { ID: string }[] }>(
    `search?query=${query}`
  );
  expect(messages).toHaveLength(1);
  return getJson<MailpitMessage>(`message/${messages[0]?.ID}`);
};

describe("NodemailerAdapter against Mailpit", () => {
  const usedIds: string[] = [];
  let moduleRef: TestingModule;
  let mail: NodemailerAdapter;

  const sendIn = async (locale: string): Promise<MailpitMessage> => {
    const to = `${randomUUID()}@acme.test`;
    const result = await mail.send({
      args: { recipientName: "Zoë <b>" },
      locale,
      template: "iam.account_deletion_canceled",
      to,
    });
    expect(result.isRight()).toBe(true);
    const message = await messageTo(to);
    usedIds.push(message.ID);
    expect(message.To.map(({ Address }) => Address)).toEqual([to]);
    return message;
  };

  beforeAll(async () => {
    const env = parseProcessEnv().fold(
      (issues) => {
        throw new InvalidEnvError(issues);
      },
      (value) => ({ ...value, MAIL_FROM: "Acme <no-reply@acme.test>" })
    );
    moduleRef = await Test.createTestingModule({
      imports: [I18nConfigModule],
      providers: [
        MailTemplateRenderer,
        NodemailerAdapter,
        { provide: EnvService, useValue: new EnvService(env) },
      ],
    }).compile();
    await moduleRef.init();
    mail = moduleRef.get(NodemailerAdapter);
  });

  afterAll(async () => {
    if (usedIds.length > 0) {
      // Without ids, Mailpit would delete the whole inbox.
      await fetch(mailpitUrl("messages"), {
        body: JSON.stringify({ IDs: usedIds }),
        headers: { "content-type": "application/json" },
        method: "DELETE",
      });
    }
    await moduleRef.close();
  });

  it("delivers sender, recipient, subject, HTML and plain text", async () => {
    const message = await sendIn("en");

    expect(message.From).toMatchObject({
      Address: "no-reply@acme.test",
      Name: "Acme",
    });
    expect(message.Subject).toBe("Your account deletion was canceled");
    expect(message.HTML).toContain(">Hello, Zoë &lt;b&gt;!</p>");
    expect(message.Text).toContain("Hello, Zoë <b>!");
  });

  it("writes the same template in the language of the recipient", async () => {
    const message = await sendIn("pt-BR");

    expect(message.Subject).toBe("A exclusão da sua conta foi cancelada");
    expect(message.Text).toContain("Olá, Zoë <b>!");
  });
});
