const ENTITIES: Readonly<Record<string, string>> = {
  "'": "&#39;",
  '"': "&quot;",
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
};

/** The only way for a variable text to enter the HTML of an e-mail (ADR-0044). */
export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/gu, (character) => ENTITIES[character] ?? character);
