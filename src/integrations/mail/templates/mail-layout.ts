import { escapeHtml } from "./escape-html";
import type {
  MailBadge,
  MailCard,
  MailContent,
  MailDetail,
  MailTone,
  RenderedMail,
} from "./mail-template";

export interface MailLayoutOptions {
  readonly appName: string;
  /** Says that the message is automatic. */
  readonly footer: string;
  /** Language of the texts, for screen readers and hyphenation. */
  readonly lang: string;
  /** Introduces the link written in full, under the button. */
  readonly linkHint: string;
}

const SANS =
  "font-family:-apple-system,BlinkMacSystemFont,Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const TABLE =
  'role="presentation" cellpadding="0" cellspacing="0" border="0"' as const;

/** Brand color: button and initials. The text over it is white. */
const ACCENT = "#5e6ad2";

/**
 * Colors of each part, as `[light, dark]`. Light goes inline, which every
 * client reads; dark overrides it only where `prefers-color-scheme` works.
 */
const COLORS = {
  badgeDanger: [
    "background-color:#fef2f2;border-color:#fecaca;color:#991b1b",
    "background-color:#2d0b0b;border-color:#7f1d1d;color:#fca5a5",
  ],
  badgeSuccess: [
    "background-color:#ecfdf5;border-color:#a7f3d0;color:#065f46",
    "background-color:#052e16;border-color:#14532d;color:#6ee7b7",
  ],
  card: [
    "background-color:#f9fafb;border-color:#d1d5db",
    "background-color:#1b1c20;border-color:#34363c",
  ],
  footer: [
    "background-color:#f9fafb;border-color:#e5e7eb;color:#4b5563",
    "background-color:#1b1c20;border-color:#222328;color:#9ca3af",
  ],
  line: ["border-color:#e5e7eb", "border-color:#2a2c32"],
  mono: [
    "background-color:#f3f4f6;border-color:#d1d5db;color:#0f172a",
    "background-color:#0e0f12;border-color:#2a2c32;color:#f7f8f8",
  ],
  muted: ["color:#4b5563", "color:#9ca3af"],
  page: ["background-color:#f3f4f6", "background-color:#0b0c0e"],
  secondary: ["color:#374151", "color:#d0d6e0"],
  strong: ["color:#0f172a", "color:#f7f8f8"],
  surface: [
    "background-color:#ffffff;border-color:#e5e7eb",
    "background-color:#141517;border-color:#26272b",
  ],
} as const satisfies Readonly<Record<string, readonly [string, string]>>;

type ColorName = keyof typeof COLORS;

const BADGE_COLORS: Readonly<Record<MailTone, ColorName>> = {
  danger: "badgeDanger",
  success: "badgeSuccess",
};

const DARK_RULES = Object.entries(COLORS)
  .map(([name, [, dark]]) => {
    const declarations = dark
      .split(";")
      .map((declaration) => `${declaration}!important`);
    return `.${name}{${declarations.join(";")}}`;
  })
  .join("\n");

const STYLE_SHEET = [
  "<style>",
  ":root{color-scheme:light dark;supported-color-schemes:light dark}",
  "@media (max-width:480px){.gutter{padding-left:20px!important;padding-right:20px!important}}",
  `@media (prefers-color-scheme:dark){\n${DARK_RULES}\n}`,
  "</style>",
].join("\n");

/** Attributes of an element with a color that follows the theme. */
const look = (color: ColorName, style: string, extraClass = ""): string =>
  `class="${color}${extraClass}" style="${style};${COLORS[color][0]}"`;

const paragraph = (attributes: string, text: string): string =>
  `<p ${attributes}>${escapeHtml(text)}</p>`;

const badge = ({ label, tone }: MailBadge): string =>
  `<span ${look(BADGE_COLORS[tone], `display:inline-block;padding:3px 10px;border-width:1px;border-style:solid;border-radius:999px;font-size:11px;line-height:16px;font-weight:600;white-space:nowrap;${MONO}`)}>&#9679;&nbsp;${escapeHtml(label)}</span>`;

/** First letter of a name, on the brand color. Decorative: the name follows. */
const initialTile = (name: string, size: number, radius: number): string => {
  const [initial = ""] = name.trim();
  return `<td width="${size}" height="${size}" align="center" valign="middle" bgcolor="${ACCENT}" aria-hidden="true" style="width:${size}px;height:${size}px;border-radius:${radius}px;color:#ffffff;font-size:13px;line-height:${size}px;font-weight:700;${MONO}">${escapeHtml(initial.toUpperCase())}</td>`;
};

const header = (appName: string): string =>
  [
    `<tr><td ${look("line", "padding:24px 32px;border-bottom-width:1px;border-bottom-style:solid", " gutter")}>`,
    `<table ${TABLE}><tr>`,
    initialTile(appName, 26, 6),
    `<td ${look("strong", "padding-left:10px;font-size:15px;line-height:20px;font-weight:600;letter-spacing:-0.3px")}>${escapeHtml(appName)}</td>`,
    "</tr></table>",
    "</td></tr>",
  ].join("\n");

const codeBlock = ({
  details,
  value,
}: NonNullable<MailContent["code"]>): string =>
  [
    `<table ${TABLE} width="100%" style="margin:0 0 24px"><tr><td align="center" ${look("mono", `padding:26px 12px;border-width:1px;border-style:solid;border-radius:8px;font-size:32px;line-height:40px;font-weight:700;letter-spacing:8px;${MONO}`)}>${escapeHtml(value)}</td></tr></table>`,
    `<table ${TABLE} width="100%" style="margin:0 0 20px"><tr><td ${look("line", "padding-top:16px;border-top-width:1px;border-top-style:solid")}>`,
    ...details.map(
      (detail) =>
        `<p ${look("muted", "margin:0;font-size:12px;line-height:20px")}><span ${look("strong", `font-weight:600;text-transform:uppercase;${MONO}`)}>${escapeHtml(detail.label)}</span>&nbsp; ${escapeHtml(detail.value)}</p>`
    ),
    "</td></tr></table>",
  ].join("\n");

const cardHeading = ({
  avatar,
  status,
  title,
}: NonNullable<MailCard["heading"]>): string =>
  [
    `<table ${TABLE} width="100%"><tr>`,
    ...(avatar ? [initialTile(title, 36, 18)] : []),
    `<td valign="middle" ${look("strong", `padding-left:${avatar ? 12 : 0}px;font-size:14px;line-height:20px;font-weight:600;word-break:break-word`)}>${escapeHtml(title)}</td>`,
    ...(status === undefined
      ? []
      : [
          `<td align="right" valign="middle" style="padding-left:12px">${badge(status)}</td>`,
        ]),
    "</tr></table>",
  ].join("\n");

const cardHighlight = ({ label, value }: MailDetail): string =>
  [
    `<p ${look("muted", `margin:0 0 6px;font-size:11px;line-height:16px;font-weight:600;text-transform:uppercase;${MONO}`)}>${escapeHtml(label)}</p>`,
    `<table ${TABLE} width="100%"><tr><td ${look("mono", `padding:8px 12px;border-width:1px;border-style:solid;border-radius:6px;font-size:13px;line-height:20px;font-weight:600;${MONO}`)}>${escapeHtml(value)}</td></tr></table>`,
  ].join("\n");

const cardDetail = ({ label, value }: MailDetail): string =>
  [
    `<table ${TABLE} width="100%"><tr>`,
    `<td valign="top" ${look("muted", "font-size:12px;line-height:20px")}>${escapeHtml(label)}</td>`,
    `<td align="right" valign="top" ${look("strong", `padding-left:12px;font-size:12px;line-height:20px;font-weight:500;${MONO}`)}>${escapeHtml(value)}</td>`,
    "</tr></table>",
  ].join("\n");

const cardBlock = ({ details = [], heading, highlight }: MailCard): string => {
  const rows = [
    ...(heading === undefined ? [] : [cardHeading(heading)]),
    ...(highlight === undefined ? [] : [cardHighlight(highlight)]),
    ...details.map(cardDetail),
  ].map((row, index) => {
    const divider =
      index === 0 ? "" : ";border-top-width:1px;border-top-style:solid";
    return `<tr><td ${look("line", `padding:14px 16px${divider}`)}>\n${row}\n</td></tr>`;
  });
  return `<table ${TABLE} width="100%" ${look("card", "margin:0 0 24px;border-width:1px;border-style:solid;border-radius:8px;border-collapse:separate")}>\n${rows.join("\n")}\n</table>`;
};

const actionBlock = (
  { label, url }: NonNullable<MailContent["action"]>,
  linkHint: string
): string => {
  const href = escapeHtml(url);
  return [
    `<table ${TABLE} style="margin:0 0 20px"><tr><td bgcolor="${ACCENT}" style="border-radius:6px">`,
    `<a href="${href}" style="display:inline-block;padding:10px 20px;font-size:14px;line-height:20px;font-weight:600;color:#ffffff;text-decoration:none">${escapeHtml(label)}&nbsp;&rarr;</a>`,
    "</td></tr></table>",
    `<p ${look("muted", "margin:0 0 16px;font-size:12px;line-height:18px")}>${escapeHtml(linkHint)}<br><a href="${href}" ${look("strong", `font-size:11px;text-decoration:none;word-break:break-all;${MONO}`)}>${href}</a></p>`,
  ].join("\n");
};

/** Tables and inline styles: what Outlook and Gmail support. */
const toHtml = (
  {
    action,
    card,
    code,
    greeting,
    notes,
    paragraphs,
    subject,
    title,
  }: MailContent,
  { appName, footer, lang, linkHint }: MailLayoutOptions
): string =>
  [
    "<!doctype html>",
    `<html lang="${escapeHtml(lang)}">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="supported-color-schemes" content="light dark">',
    `<title>${escapeHtml(subject)}</title>`,
    STYLE_SHEET,
    "</head>",
    `<body ${look("page", `margin:0;padding:0;${SANS}`)}>`,
    // What the inbox shows next to the subject.
    `<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(paragraphs.join(" "))}</div>`,
    `<table ${TABLE} width="100%" ${look("page", "margin:0")}><tr><td align="center" style="padding:36px 16px">`,
    `<table ${TABLE} width="100%" ${look("surface", `max-width:600px;border-width:1px;border-style:solid;border-radius:10px;border-collapse:separate;overflow:hidden;text-align:left;${SANS}`)}>`,
    header(appName),
    '<tr><td class="gutter" style="padding:32px 32px 20px">',
    `<h1 ${look("strong", "margin:0 0 12px;font-size:20px;line-height:26px;font-weight:600;letter-spacing:-0.4px")}>${escapeHtml(title)}</h1>`,
    ...[greeting, ...paragraphs].map((text) =>
      paragraph(
        look("secondary", "margin:0 0 12px;font-size:14px;line-height:22px"),
        text
      )
    ),
    '<div style="height:10px;line-height:10px;font-size:10px">&nbsp;</div>',
    ...(code === undefined ? [] : [codeBlock(code)]),
    ...(card === undefined ? [] : [cardBlock(card)]),
    ...(action === undefined ? [] : [actionBlock(action, linkHint)]),
    ...notes.map((text) =>
      paragraph(
        look("muted", "margin:0 0 12px;font-size:12px;line-height:18px"),
        text
      )
    ),
    "</td></tr>",
    `<tr><td ${look("footer", "padding:20px 32px;border-top-width:1px;border-top-style:solid;border-radius:0 0 9px 9px;font-size:12px;line-height:18px", " gutter")}>${escapeHtml(footer)}</td></tr>`,
    "</table>",
    "</td></tr></table>",
    "</body>",
    "</html>",
  ].join("\n");

const toText = (
  { action, card, code, greeting, notes, paragraphs, title }: MailContent,
  { appName, footer }: MailLayoutOptions
): string => {
  const details = [
    ...(code?.details ?? []),
    ...(card?.highlight === undefined ? [] : [card.highlight]),
    ...(card?.details ?? []),
  ];
  return [
    appName,
    title,
    greeting,
    ...paragraphs,
    ...(code === undefined ? [] : [code.value]),
    ...details.map(({ label, value }) => `${label}: ${value}`),
    ...(action === undefined ? [] : [`${action.label}:\n${action.url}`]),
    ...notes,
    footer,
  ]
    .join("\n\n")
    .concat("\n");
};

/**
 * The common look of every e-mail. HTML and plain text come from the same
 * content, and every variable is escaped here, in the HTML only (ADR-0044).
 */
export const renderLayout = (
  content: MailContent,
  options: MailLayoutOptions
): RenderedMail => ({
  html: toHtml(content, options),
  subject: content.subject,
  text: toText(content, options),
});
