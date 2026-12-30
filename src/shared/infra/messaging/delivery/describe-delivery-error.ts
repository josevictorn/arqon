import { DomainError } from "@/shared/core/errors/domain-error";

/** Limit of `event_deliveries.last_error`, in characters. */
export const MAX_LAST_ERROR_LENGTH = 2048;
const MAX_CAUSES = 5;
/** Codes such as `P2002`, `23505`, `ECONNREFUSED`; anything else is dropped. */
const ERROR_CODE = /^[\w.-]{1,64}$/u;

const describeOne = (error: unknown): string => {
  if (error instanceof DomainError) {
    return error.code;
  }
  if (!(error instanceof Error)) {
    return `Non-error value (${typeof error})`;
  }
  const { code } = error as { code?: unknown };
  return typeof code === "string" && ERROR_CODE.test(code)
    ? `${error.name} [${code}]`
    : error.name;
};

/**
 * Text of `last_error`: names and codes of the error and of its `cause` chain.
 * Never the message, nor the `args` of a `DomainError`: they may carry the
 * payload or personal data (Prisma, for one, prints the query arguments).
 */
export const describeDeliveryError = (error: unknown): string => {
  const parts = [describeOne(error)];
  let current = error;
  while (
    parts.length <= MAX_CAUSES &&
    current instanceof Error &&
    current.cause !== undefined
  ) {
    current = current.cause;
    parts.push(describeOne(current));
  }
  return parts.join(" <- ").slice(0, MAX_LAST_ERROR_LENGTH);
};
