import { describe, expect, it } from "vitest";
import {
  MAX_LOG_ARRAY_ITEMS,
  MAX_LOG_DEPTH,
  MAX_LOG_STRING_LENGTH,
  sanitizeLogAttributes,
  sanitizeLogMessage,
} from "./sanitize-log-attributes";

describe("sanitizeLogAttributes", () => {
  it("cuts strings at 512 chars, at any depth", () => {
    const long = "x".repeat(2000);
    const result = sanitizeLogAttributes({ a: long, nested: { b: long } });

    expect(result.a).toHaveLength(MAX_LOG_STRING_LENGTH);
    expect((result.nested as { b: string }).b).toHaveLength(
      MAX_LOG_STRING_LENGTH
    );
    expect(sanitizeLogAttributes({ short: "ok" })).toEqual({ short: "ok" });
  });

  it("keeps only the first 10 array items", () => {
    const items = Array.from({ length: 25 }, (_, index) => index);

    expect(sanitizeLogAttributes({ items }).items).toEqual(
      items.slice(0, MAX_LOG_ARRAY_ITEMS)
    );
  });

  it("keeps primitives and converts what JSON cannot hold", () => {
    expect(
      sanitizeLogAttributes({
        big: 10n,
        bool: true,
        date: new Date("2026-11-28T10:00:00.000Z"),
        fn: () => 1,
        invalidDate: new Date("nope"),
        nil: null,
        num: 1.5,
        symbol: Symbol("s"),
        undef: undefined,
      })
    ).toEqual({
      big: "10",
      bool: true,
      date: "2026-11-28T10:00:00.000Z",
      invalidDate: null,
      nil: null,
      num: 1.5,
    });
  });

  it("keeps name and message of an Error, never its stack", () => {
    const error = new TypeError("m".repeat(600));

    expect(sanitizeLogAttributes({ error })).toEqual({
      error: { message: "m".repeat(MAX_LOG_STRING_LENGTH), name: "TypeError" },
    });
  });

  it("replaces cycles, deep values and class instances by markers", () => {
    const cyclic: Record<string, unknown> = { name: "root" };
    cyclic.self = cyclic;
    let deep: Record<string, unknown> = { leaf: true };
    for (let level = 0; level < MAX_LOG_DEPTH + 2; level += 1) {
      deep = { child: deep };
    }
    class Thing {}

    const result = sanitizeLogAttributes({
      buffer: Buffer.from("secret"),
      cyclic,
      deep,
      noProto: Object.assign(Object.create(null) as object, { a: 1 }),
      thing: new Thing(),
    });

    expect(result.cyclic).toEqual({ name: "root", self: "[Circular]" });
    expect(JSON.stringify(result.deep)).toContain("[Truncated]");
    expect(result.buffer).toBe("[Buffer]");
    expect(result.thing).toBe("[Thing]");
    expect(result.noProto).toEqual({ a: 1 });
  });

  it("allows the same object twice when it is not a cycle", () => {
    const shared = { id: 1 };

    expect(sanitizeLogAttributes({ a: shared, b: [shared] })).toEqual({
      a: { id: 1 },
      b: [{ id: 1 }],
    });
  });
});

describe("sanitizeLogMessage", () => {
  it("cuts messages at 512 chars", () => {
    expect(sanitizeLogMessage("y".repeat(600))).toHaveLength(
      MAX_LOG_STRING_LENGTH
    );
    expect(sanitizeLogMessage("ok")).toBe("ok");
  });
});
