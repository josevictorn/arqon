import { describe, expect, it, vi } from "vitest";
import { TooManyRequestsError } from "@/shared/core/errors/common-errors";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { MemberLookupLimiter } from "./member-lookup.limiter";

/** `member-lookup:<sha256 hex>`. */
const HASHED_KEY = /^member-lookup:[0-9a-f]{64}$/u;

const record = (isBlocked: boolean, timeToBlockExpire: number) => ({
  isBlocked,
  timeToBlockExpire,
  timeToExpire: 60,
  totalHits: 1,
});

describe("MemberLookupLimiter", () => {
  it("counts 30 per minute per user, without the raw id in the key", async () => {
    const increment = vi.fn().mockResolvedValue(record(false, 0));
    const limiter = new MemberLookupLimiter({ increment });
    const userId = fakeUuidV7();

    const result = await limiter.consume(userId);
    await limiter.consume(userId);
    await limiter.consume(fakeUuidV7());

    expect(result.isRight()).toBe(true);
    expect(increment).toHaveBeenCalledWith(
      expect.stringMatching(HASHED_KEY),
      60_000,
      30,
      60_000,
      "member-lookup"
    );
    const [first, second, other] = increment.mock.calls.map(([key]) => key);
    expect(second).toBe(first);
    expect(other).not.toBe(first);
  });

  it.each([
    [42, 42],
    [0, 1],
  ])(
    "refuses over the limit (%s s left: retry after %s s)",
    async (left, retryAfterSeconds) => {
      const limiter = new MemberLookupLimiter({
        increment: () => Promise.resolve(record(true, left)),
      });

      const { value } = await limiter.consume(fakeUuidV7());

      expect(value).toBeInstanceOf(TooManyRequestsError);
      expect(value).toMatchObject({ args: { retryAfterSeconds } });
    }
  );
});
