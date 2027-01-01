export interface RenderedMail {
  readonly html: string;
  readonly subject: string;
  readonly text: string;
}

/** Text of `i18n/locales/<locale>/emails/`, with `{placeholders}` replaced. */
export type MailTextReader = (
  key: `emails.${string}`,
  args?: Readonly<Record<string, string>>
) => string;

export type MailTemplate<Args> = (
  args: Args,
  text: MailTextReader
) => RenderedMail;
