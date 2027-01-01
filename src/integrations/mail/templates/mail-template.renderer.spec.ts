import { Test, type TestingModule } from "@nestjs/testing";
import { I18nService } from "nestjs-i18n";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MailGateway } from "@/integrations/mail/contracts/mail.gateway";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { I18nConfigModule } from "@/shared/infra/i18n/i18n-config.module";
import type { RenderedMail } from "./mail-template";
import { MailTemplateRenderer } from "./mail-template.renderer";
import type {
  MailTemplateCatalog,
  MailTemplateName,
} from "./mail-template-catalog";

const AT = new Date("2027-03-05T15:30:00Z");
const TOKEN = "a+b/c=&d";
const ENCODED_TOKEN = "a%2Bb%2Fc%3D%26d";

const ARGS: MailTemplateCatalog = {
  "iam.account_deletion_canceled": { recipientName: "Ana" },
  "iam.account_deletion_requested": {
    deletionScheduledFor: AT,
    recipientName: "Ana",
  },
  "iam.email_verification": {
    expiresAt: AT,
    recipientName: "Ana",
    verificationToken: TOKEN,
  },
  "iam.mfa_email_otp": {
    expiresAt: AT,
    otpCode: "042137",
    recipientName: "Ana",
  },
  "iam.password_reset": {
    expiresAt: AT,
    recipientName: "Ana",
    resetToken: TOKEN,
  },
  "tenancy.organization_invite": {
    expiresAt: AT,
    inviteToken: TOKEN,
    organizationName: "Globex",
  },
};
const TEMPLATES = Object.keys(ARGS) as MailTemplateName[];
/** A placeholder or an i18n key that reached the recipient. */
const LEFTOVER = /\{\w+\}|emails\.\w+|undefined|Invalid Date/u;
/** First class of an element: the one that carries its colors. */
const THEMED_CLASS = /class="(?!gutter)(?<name>\w+)/gu;
/** ICU may put a narrow no-break space before "PM". */
const ENGLISH_DATE = /March 5, 2027 at 3:30\sPM UTC/u;
const PORTUGUESE_DATE = /5 de março de 2027 às 15:30 UTC/u;

describe("MailTemplateRenderer", () => {
  let moduleRef: TestingModule;
  let renderer: MailTemplateRenderer;

  const render = <Name extends MailTemplateName>(
    template: Name,
    locale: string,
    args: Partial<MailTemplateCatalog[Name]> = {}
  ): RenderedMail =>
    renderer.render({
      args: { ...ARGS[template], ...args },
      locale,
      template,
    });

  beforeAll(async () => {
    const env = {
      APP_NAME: "Acme & Co",
      APP_WEB_URL: "https://acme.test/app",
      CORS_ORIGINS: [] as string[],
      JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
    } as Env;
    moduleRef = await Test.createTestingModule({
      imports: [I18nConfigModule],
      providers: [
        MailTemplateRenderer,
        { provide: EnvService, useValue: new EnvService(env) },
      ],
    }).compile();
    await moduleRef.init();
    renderer = moduleRef.get(MailTemplateRenderer);
  });

  afterAll(() => moduleRef.close());

  describe.each(["en", "pt-BR"])("in %s", (locale) => {
    it.each(TEMPLATES)("%s has a complete subject, HTML and text", (name) => {
      const { html, subject, text } = render(name, locale);

      for (const part of [subject, html, text]) {
        expect(part.trim()).not.toBe("");
        expect(part).not.toMatch(LEFTOVER);
      }
      expect(html).toContain(`<html lang="${locale}">`);
      expect(html).toContain("Acme &amp; Co</td>");
      expect(text.startsWith("Acme & Co\n")).toBe(true);
    });
  });

  it.each(TEMPLATES)("%s differs between the languages", (name) => {
    expect(render(name, "en").subject).not.toBe(render(name, "pt-BR").subject);
  });

  it.each([
    ["iam.email_verification", "https://acme.test/app/verify-email"],
    ["iam.password_reset", "https://acme.test/app/reset-password"],
    ["tenancy.organization_invite", "https://acme.test/app/invites"],
  ] as const)("%s links to %s with the token encoded", (name, page) => {
    const { html, text } = render(name, "en");

    const link = `${page}?token=${ENCODED_TOKEN}`;
    expect(html).toContain(`href="${link}"`);
    expect(text).toContain(link);
  });

  it("sends the deletion notice to the home page, without a token", () => {
    expect(render("iam.account_deletion_requested", "en").html).toContain(
      'href="https://acme.test/app/"'
    );
  });

  it("shows the code in the body, never in the subject", () => {
    const { html, subject, text } = render("iam.mfa_email_otp", "en");

    expect(html).toContain("042137");
    expect(text).toContain("042137");
    expect(subject).not.toContain("042137");
  });

  it.each([
    ["en", "en", ENGLISH_DATE],
    ["pt-BR", "pt-BR", PORTUGUESE_DATE],
    ["pt", "pt-BR", PORTUGUESE_DATE],
    ["fr", "en", ENGLISH_DATE],
  ])("writes texts and dates for %s in %s", (locale, lang, date) => {
    const { html, text } = render("iam.password_reset", locale);

    expect(html).toContain(`<html lang="${lang}">`);
    expect(text).toMatch(date);
  });

  it.each([
    ["iam.account_deletion_requested", "badgeDanger"],
    ["iam.account_deletion_canceled", "badgeSuccess"],
  ] as const)("%s shows the status in the tone %s", (name, tone) => {
    expect(render(name, "en").html).toContain(`<span class="${tone}"`);
  });

  it.each(TEMPLATES.filter((name) => name !== "iam.account_deletion_canceled"))(
    "%s says its date in the HTML and in the text",
    (name) => {
      const { html, text } = render(name, "en");

      expect(html).toMatch(ENGLISH_DATE);
      expect(text).toMatch(ENGLISH_DATE);
    }
  );

  it("has a light look inline and a dark one for the clients that ask", () => {
    const { html } = render("iam.password_reset", "en");

    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain("@media (prefers-color-scheme:dark)");
    for (const { groups } of html.matchAll(THEMED_CLASS)) {
      expect(html).toContain(`\n.${groups?.name}{`);
    }
  });

  it("shows the whole first character of a name, even an emoji", () => {
    expect(
      render("tenancy.organization_invite", "en", {
        organizationName: "🚀 Labs",
      }).html
    ).toContain(">🚀</td>");
  });

  it("escapes a name in the HTML only", () => {
    const name = `<script>"a" & 'b'</script>`;
    const escaped =
      "&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;";

    const user = render("iam.password_reset", "en", { recipientName: name });
    const organization = render("tenancy.organization_invite", "en", {
      organizationName: name,
    });

    expect(user.html).toContain(`Hello, ${escaped}!`);
    expect(user.text).toContain(`Hello, ${name}!`);
    expect(organization.html).toContain(`<title>Invitation to join ${escaped}`);
    expect(`${user.html}${organization.html}`).not.toContain("<script>");
  });

  it.each(["$t(errors.mail.rejected)", "{appName}", "$&"])(
    "takes the name %s literally",
    (recipientName) => {
      expect(
        render("iam.password_reset", "en", { recipientName }).text
      ).toContain(`Hello, ${recipientName}!`);
    }
  );

  it.each([
    ["does not exist", (key: string) => key],
    ['needs "other"', () => "{other}"],
  ])("fails when a text %s, without quoting the arguments", (problem, text) => {
    vi.spyOn(moduleRef.get(I18nService), "translate").mockImplementation(
      text as never
    );

    expect(() => render("iam.password_reset", "en")).toThrow(problem);
    expect(() => render("iam.password_reset", "en")).not.toThrow("Ana");

    vi.restoreAllMocks();
  });

  it("does not compile with a missing or foreign argument", () => {
    const base = { locale: "en", to: "ana@acme.test" };
    const calls = (mail: MailGateway) => [
      mail.send({
        ...base,
        // @ts-expect-error: `recipientName` is missing.
        args: { expiresAt: AT, resetToken: TOKEN },
        template: "iam.password_reset",
      }),
      // @ts-expect-error: the arguments are the ones of another template.
      mail.send({
        ...base,
        args: ARGS["iam.mfa_email_otp"],
        template: "tenancy.organization_invite",
      }),
    ];

    expect(calls).toBeTypeOf("function");
  });
});
