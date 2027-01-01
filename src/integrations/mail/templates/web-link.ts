/** Pages of the frontend that the e-mails open: a contract with it (ADR-0044). */
export const WEB_PATHS = {
  emailVerification: "/verify-email",
  home: "/",
  organizationInvite: "/invites",
  passwordReset: "/reset-password",
} as const;

export type WebPath = (typeof WEB_PATHS)[keyof typeof WEB_PATHS];

const TRAILING_SLASHES = /\/+$/u;

/** Keeps the sub-path of `baseUrl` (`APP_WEB_URL`), if any. */
export const buildWebLink = (
  baseUrl: string,
  path: WebPath,
  token?: string
): string => {
  const url = new URL(baseUrl);
  url.pathname = `${url.pathname.replace(TRAILING_SLASHES, "")}${path}`;
  if (token !== undefined) {
    url.searchParams.set("token", token);
  }
  return url.toString();
};
