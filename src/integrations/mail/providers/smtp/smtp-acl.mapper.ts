import type { NodemailerError } from "nodemailer";
import { MailAuthenticationError } from "@/integrations/mail/contracts/mail.gateway";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";

const FIRST_TRANSIENT_REPLY = 400;
const FIRST_PERMANENT_REPLY = 500;
/** "Authentication required" (RFC 4954), answered to any command. */
const AUTHENTICATION_REQUIRED = 530;
const CONNECTION_CODES: ReadonlySet<string> = new Set([
  "ECONNECTION",
  "EDNS",
  "ESOCKET",
  // STARTTLS missing, refused or failed: the session never became usable.
  "ETLS",
]);

const shapeOf = (error: unknown): Partial<NodemailerError> =>
  typeof error === "object" && error !== null ? error : {};

const isAuthentication = ({
  code,
  responseCode,
}: Partial<NodemailerError>): boolean =>
  code === "EAUTH" ||
  code === "ENOAUTH" ||
  responseCode === AUTHENTICATION_REQUIRED;

/** Codes only: the messages of the server quote the address (ADR-0044). */
const describe = ({
  code,
  originalCode,
  responseCode,
}: Partial<NodemailerError>): string =>
  [
    responseCode === undefined ? undefined : `SMTP ${responseCode}`,
    code,
    originalCode,
  ]
    .filter((part) => part !== undefined)
    .join(", ") || "unknown reason";

/**
 * Translates what `nodemailer` throws to the mail contract. Its errors carry
 * the address and the reply of the server, and the log prints every `cause`:
 * the original error is dropped, never attached.
 */
export class SmtpAclMapper {
  /** Whether the server (or the address itself) refused the message for good. */
  static isRejection(error: unknown): boolean {
    const shape = shapeOf(error);
    if (isAuthentication(shape) || shape.code === "ETLS") {
      return false;
    }
    return shape.responseCode === undefined
      ? shape.code === "EENVELOPE"
      : shape.responseCode >= FIRST_PERMANENT_REPLY;
  }

  /** The exception to throw in place of an error that is not a rejection. */
  static toException(error: unknown): unknown {
    const shape = shapeOf(error);
    if (shape.name === "AbortError") {
      // A decision of the caller: retrying it would be wrong.
      return error;
    }
    const reason = describe(shape);
    const { code = "", responseCode } = shape;
    if (code === "ETIMEDOUT") {
      return new TransientIntegrationError(
        "timeout",
        `The mail server did not answer in time (${reason}).`
      );
    }
    if (
      responseCode !== undefined &&
      responseCode >= FIRST_TRANSIENT_REPLY &&
      responseCode < FIRST_PERMANENT_REPLY
    ) {
      return new TransientIntegrationError(
        "server_error",
        `The mail server could not take the message now (${reason}).`
      );
    }
    if (CONNECTION_CODES.has(code)) {
      return new TransientIntegrationError(
        "network",
        `The mail server could not be reached (${reason}).`
      );
    }
    return isAuthentication(shape)
      ? new MailAuthenticationError(reason)
      : new Error(`The e-mail could not be sent (${reason}).`);
  }
}
