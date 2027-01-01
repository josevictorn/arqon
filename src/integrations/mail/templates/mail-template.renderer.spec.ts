import { Test, type TestingModule } from "@nestjs/testing";
import { I18nService } from "nestjs-i18n";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { I18nConfigModule } from "@/shared/infra/i18n/i18n-config.module";
import { MailTemplateRenderer } from "./mail-template.renderer";

describe("MailTemplateRenderer", () => {
  let moduleRef: TestingModule;
  let renderer: MailTemplateRenderer;

  const render = (locale: string, recipientName = "Ana") =>
    renderer.render({
      args: { recipientName },
      locale,
      template: "system.test_message",
    });

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [I18nConfigModule],
      providers: [MailTemplateRenderer],
    }).compile();
    await moduleRef.init();
    renderer = moduleRef.get(MailTemplateRenderer);
  });

  afterAll(() => moduleRef.close());

  it.each([
    ["en", "Test message", "Hello, Ana!"],
    ["pt-BR", "Mensagem de teste", "Olá, Ana!"],
    ["pt", "Mensagem de teste", "Olá, Ana!"],
    ["fr", "Test message", "Hello, Ana!"],
  ])("renders %s with no HTTP request", (locale, subject, greeting) => {
    const mail = render(locale);

    expect(mail.subject).toBe(subject);
    expect(mail.html).toContain(`<p>${greeting}</p>`);
    expect(mail.text).toContain(greeting);
  });

  it("escapes a variable in the HTML only", () => {
    const name = `<script>"a" & 'b'</script>`;

    const mail = render("en", name);

    expect(mail.html).toContain(
      "Hello, &lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;!"
    );
    expect(mail.html).not.toContain("<script>");
    expect(mail.text).toContain(`Hello, ${name}!`);
  });

  it.each(["$t(errors.mail.rejected)", "{recipientName}", "$&"])(
    "takes the variable %s literally",
    (name) => {
      expect(render("en", name).text).toContain(`Hello, ${name}!`);
    }
  );

  it.each([
    ["does not exist", (key: string) => key],
    ['needs "other"', () => "{other}"],
  ])("fails when a text %s, without quoting the arguments", (problem, text) => {
    vi.spyOn(moduleRef.get(I18nService), "translate").mockImplementation(
      text as never
    );

    expect(() => render("en", "Ana")).toThrow(problem);
    expect(() => render("en", "Ana")).not.toThrow("Ana");

    vi.restoreAllMocks();
  });
});
