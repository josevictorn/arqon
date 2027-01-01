/** Arguments of each e-mail: a missing one is a compile error (ADR-0044). */
export interface MailTemplateCatalog {
  /** Proves that the delivery works; the real e-mails come in T5.03b. */
  readonly "system.test_message": { readonly recipientName: string };
}

export type MailTemplateName = keyof MailTemplateCatalog;
