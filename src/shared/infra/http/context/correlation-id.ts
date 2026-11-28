import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";

export const CORRELATION_ID_HEADER = "x-correlation-id";

export const CORRELATION_ID_MAX_LENGTH = 128;

const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._-]+$/u;

/**
 * Correlation id of a request: the client's `x-correlation-id` when it is a
 * single value of at most 128 chars in `[A-Za-z0-9._-]`, otherwise a new
 * UUIDv7. Anything else could inject content into logs and headers.
 */
export const resolveCorrelationId = (
  header: string | readonly string[] | undefined
): string =>
  typeof header === "string" &&
  header.length <= CORRELATION_ID_MAX_LENGTH &&
  CORRELATION_ID_PATTERN.test(header)
    ? header
    : UniqueEntityID.create().toString();
