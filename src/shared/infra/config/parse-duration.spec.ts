import { describe, expect, it } from "vitest";
import { type Duration, parseDuration } from "./parse-duration";

describe("parseDuration", () => {
  it.each([
    [1500, 1500],
    ["250ms", 250],
    ["30s", 30_000],
    ["1m", 60_000],
    ["2h", 7_200_000],
    ["7d", 604_800_000],
  ] as const)("%s → %d ms", (duration, expected) => {
    expect(parseDuration(duration)).toBe(expected);
  });

  it.each([0, -1, 1.5, "0s", "1.5m", "-1m", "1w", "m", " 1m"])(
    "rejects %s",
    (duration) => {
      expect(() => parseDuration(duration as Duration)).toThrow(RangeError);
    }
  );
});
