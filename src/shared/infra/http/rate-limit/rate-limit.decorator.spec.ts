import { Reflector } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import {
  RATE_LIMIT_BY_METADATA,
  RateLimit,
  SkipRateLimit,
} from "./rate-limit.decorator";

/** Metadata keys of `@nestjs/throttler` (`THROTTLER_*` + throttler name). */
const THROTTLER_LIMIT = "THROTTLER:LIMIT";
const THROTTLER_TTL = "THROTTLER:TTL";
const THROTTLER_SKIP = "THROTTLER:SKIP";

class Routes {
  @RateLimit({ by: "ip", limit: 5, ttl: "1m" })
  login(): void {
    // Route under test.
  }

  @SkipRateLimit()
  probe(): void {
    // Route under test.
  }
}

describe("@RateLimit / @SkipRateLimit", () => {
  const reflector = new Reflector();

  it("@RateLimit overrides the default throttler with ttl in ms and records `by`", () => {
    const handler = Routes.prototype.login;

    expect(reflector.get(`${THROTTLER_LIMIT}default`, handler)).toBe(5);
    expect(reflector.get(`${THROTTLER_TTL}default`, handler)).toBe(60_000);
    expect(reflector.get(RATE_LIMIT_BY_METADATA, handler)).toBe("ip");
  });

  it("@SkipRateLimit skips the default and the organization throttlers", () => {
    const handler = Routes.prototype.probe;

    expect(reflector.get(`${THROTTLER_SKIP}default`, handler)).toBe(true);
    expect(reflector.get(`${THROTTLER_SKIP}organization`, handler)).toBe(true);
  });

  it.each([0, -1, 1.5])(
    "@RateLimit rejects limit %s at declaration",
    (limit) => {
      expect(() => RateLimit({ by: "ip", limit, ttl: "1m" })).toThrow(
        RangeError
      );
    }
  );

  it("@RateLimit rejects an invalid ttl at declaration", () => {
    expect(() => RateLimit({ by: "user", limit: 1, ttl: 0 })).toThrow(
      RangeError
    );
  });
});
