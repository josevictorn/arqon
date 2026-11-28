import { describe, expect, it } from "vitest";
import {
  assertNonNegativeInteger,
  assertPositiveInteger,
  escapeGlobPattern,
  prefixMatchPattern,
} from "./redis-key-utils";

describe("redis key utils", () => {
  it("keeps a plain key as is", () => {
    expect(escapeGlobPattern("permissions:org:A:user:1")).toBe(
      "permissions:org:A:user:1"
    );
  });

  it("escapes every glob special character", () => {
    expect(escapeGlobPattern("a*b?c[d]e\\f^g")).toBe(
      "a\\*b\\?c\\[d\\]e\\\\f\\^g"
    );
  });

  it("matches every key that starts with the literal prefix", () => {
    expect(prefixMatchPattern("acme:billing:*")).toBe("acme:billing:\\**");
  });

  it.each([1, 15 * 60])("accepts %s as a positive integer", (value) => {
    expect(() => assertPositiveInteger("ttlSeconds", value)).not.toThrow();
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects %s as a positive integer, naming the option",
    (value) => {
      expect(() => assertPositiveInteger("ttlSeconds", value)).toThrow(
        new RangeError(`ttlSeconds must be a positive integer, got ${value}.`)
      );
    }
  );

  it.each([0, 500])("accepts %s as a non-negative integer", (value) => {
    expect(() => assertNonNegativeInteger("waitMs", value)).not.toThrow();
  });

  it.each([-1, 0.5])("rejects %s as a non-negative integer", (value) => {
    expect(() => assertNonNegativeInteger("waitMs", value)).toThrow(
      new RangeError(`waitMs must be a non-negative integer, got ${value}.`)
    );
  });
});
