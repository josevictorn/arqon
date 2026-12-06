import type { LogAttributes } from "@/shared/application/logging/logger.port";

/** ADR-0013 §4.3: strings in log metadata are cut at 512 chars. */
export const MAX_LOG_STRING_LENGTH = 512;
/** ADR-0013 §4.3: arrays in log metadata keep only their first 10 items. */
export const MAX_LOG_ARRAY_ITEMS = 10;
/** Deeper values become `"[Truncated]"`: a log line is not a dump. */
export const MAX_LOG_DEPTH = 5;

const CIRCULAR = "[Circular]";
const TRUNCATED = "[Truncated]";

const isPlainObject = (value: object): value is Record<string, unknown> => {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const sanitizeValue = (
  value: unknown,
  depth: number,
  ancestors: WeakSet<object>
): unknown => {
  if (typeof value === "string") {
    return value.length > MAX_LOG_STRING_LENGTH
      ? value.slice(0, MAX_LOG_STRING_LENGTH)
      : value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "function" || typeof value === "symbol") {
    return undefined;
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (value instanceof Error) {
    // Name and message only: stacks belong to the 5xx canonical line (`err`).
    return {
      message: sanitizeValue(value.message, depth + 1, ancestors),
      name: value.name,
    };
  }
  if (ancestors.has(value)) {
    return CIRCULAR;
  }
  if (depth >= MAX_LOG_DEPTH) {
    return TRUNCATED;
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value
        .slice(0, MAX_LOG_ARRAY_ITEMS)
        .map((item: unknown) => sanitizeValue(item, depth + 1, ancestors));
    }
    // Class instances (Buffer, Map, streams...) are not log metadata.
    if (!isPlainObject(value)) {
      return `[${value.constructor?.name ?? "Object"}]`;
    }
    return sanitizeRecord(value, depth + 1, ancestors);
  } finally {
    ancestors.delete(value);
  }
};

const sanitizeRecord = (
  record: Readonly<Record<string, unknown>>,
  depth: number,
  ancestors: WeakSet<object>
): Record<string, unknown> => {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    const clean = sanitizeValue(value, depth, ancestors);
    if (clean !== undefined) {
      sanitized[key] = clean;
    }
  }
  return sanitized;
};

/**
 * Copy of `attributes` that is safe to log (ADR-0013 §4.3): strings cut at
 * 512 chars, arrays at 10 items, depth limited, cycles and class instances
 * replaced by markers, functions dropped. Key redaction is Pino's `redact`.
 */
export const sanitizeLogAttributes = (
  attributes: LogAttributes
): Record<string, unknown> => sanitizeRecord(attributes, 0, new WeakSet());

/** A log message, cut like any other string. */
export const sanitizeLogMessage = (message: string): string =>
  message.length > MAX_LOG_STRING_LENGTH
    ? message.slice(0, MAX_LOG_STRING_LENGTH)
    : message;
