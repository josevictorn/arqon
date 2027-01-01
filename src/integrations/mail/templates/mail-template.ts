import type { WebPath } from "./web-link";

export interface RenderedMail {
  readonly html: string;
  readonly subject: string;
  readonly text: string;
}

export type MailTone = "danger" | "success";

/** A short label whose color tells good news from bad. */
export interface MailBadge {
  readonly label: string;
  readonly tone: MailTone;
}

export interface MailDetail {
  readonly label: string;
  readonly value: string;
}

/** The facts of the e-mail, in a box. At least one of the parts. */
export interface MailCard {
  /** One line each: label on the left, value on the right. */
  readonly details?: readonly MailDetail[];
  /** Whom or what the e-mail is about. HTML only: the texts also say it. */
  readonly heading?: {
    /** Shows the first letter of the title. */
    readonly avatar: boolean;
    readonly status?: MailBadge;
    readonly title: string;
  };
  /** The one fact that cannot go unnoticed. */
  readonly highlight?: MailDetail;
}

/**
 * What an e-mail says, in plain text: a template never writes HTML, so only
 * the layout escapes (ADR-0044).
 */
export interface MailContent {
  /** The button; its link is also written in full. */
  readonly action?: { readonly label: string; readonly url: string };
  readonly card?: MailCard;
  /** A code to copy, shown large. */
  readonly code?: {
    readonly details: readonly MailDetail[];
    readonly value: string;
  };
  readonly greeting: string;
  /** At the end: "was it not you?"... */
  readonly notes: readonly string[];
  readonly paragraphs: readonly string[];
  readonly subject: string;
  readonly title: string;
}

/** Text of `i18n/locales/<locale>/emails/`, with `{placeholders}` replaced. */
export type MailTextReader = (
  key: `emails.${string}`,
  args?: Readonly<Record<string, string>>
) => string;

export interface MailTemplateContext {
  /** Date and time in the language of the recipient, in UTC. */
  readonly dateTime: (date: Date) => string;
  /** Page of the frontend, with the token encoded in the query. */
  readonly link: (path: WebPath, token?: string) => string;
  /** `{appName}` is always available. */
  readonly text: MailTextReader;
}

export type MailTemplate<Args> = (
  args: Args,
  context: MailTemplateContext
) => MailContent;
