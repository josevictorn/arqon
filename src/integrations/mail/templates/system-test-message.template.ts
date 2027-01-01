import { escapeHtml } from "./escape-html";
import type { MailTemplate } from "./mail-template";
import type { MailTemplateCatalog } from "./mail-template-catalog";

export const systemTestMessage: MailTemplate<
  MailTemplateCatalog["system.test_message"]
> = ({ recipientName }, text) => {
  const greeting = text("emails.system.test_message.greeting", {
    recipientName,
  });
  const body = text("emails.system.test_message.body");
  return {
    html: `<!doctype html><html><body><p>${escapeHtml(greeting)}</p><p>${escapeHtml(body)}</p></body></html>`,
    subject: text("emails.system.test_message.subject"),
    text: `${greeting}\n\n${body}\n`,
  };
};
