/** Characters with a special meaning in a Redis glob-style pattern. */
const GLOB_SPECIAL_CHARS = /[*?[\]\\^]/gu;

/** `value` as a literal inside a `SCAN MATCH` pattern (`a*b` → `a\*b`). */
export const escapeGlobPattern = (value: string): string =>
  value.replaceAll(GLOB_SPECIAL_CHARS, "\\$&");

/** `SCAN MATCH` pattern of every key that starts with `prefix`, literally. */
export const prefixMatchPattern = (prefix: string): string =>
  `${escapeGlobPattern(prefix)}*`;

/** @throws RangeError when `value` is not an integer `> 0`. */
export const assertPositiveInteger = (name: string, value: number): void => {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer, got ${value}.`);
  }
};

/** @throws RangeError when `value` is not an integer `>= 0`. */
export const assertNonNegativeInteger = (name: string, value: number): void => {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(
      `${name} must be a non-negative integer, got ${value}.`
    );
  }
};
