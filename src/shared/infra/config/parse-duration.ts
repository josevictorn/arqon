/** Milliseconds, or an integer with a unit: `"500ms"`, `"30s"`, `"1m"`, `"1h"`, `"7d"`. */
export type Duration = number | `${number}${"ms" | "s" | "m" | "h" | "d"}`;

const DURATION_PATTERN = /^(?<amount>\d+)(?<unit>ms|s|m|h|d)$/u;

const MS_PER_UNIT: ReadonlyMap<string, number> = new Map([
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["m", 60_000],
  ["ms", 1],
  ["s", 1000],
]);

/**
 * `Duration` in milliseconds (`@nestjs/throttler` ≥ 5 takes `ttl` in ms).
 * @throws RangeError when the result is not a positive integer.
 */
export const parseDuration = (duration: Duration): number => {
  const ms = typeof duration === "number" ? duration : millisecondsOf(duration);
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    throw new RangeError(
      `Invalid duration ${JSON.stringify(duration)}: expected a positive integer of ms or "<n>ms|s|m|h|d".`
    );
  }
  return ms;
};

const millisecondsOf = (duration: string): number => {
  const match = DURATION_PATTERN.exec(duration);
  if (match === null) {
    return Number.NaN;
  }
  const { amount = "", unit = "" } = match.groups ?? {};
  return Number(amount) * (MS_PER_UNIT.get(unit) ?? Number.NaN);
};
