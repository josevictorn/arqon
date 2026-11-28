import { describe, expect, it } from "vitest";
import {
  CORRELATION_ID_MAX_LENGTH,
  resolveCorrelationId,
} from "./correlation-id";

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

describe("resolveCorrelationId", () => {
  it.each([
    "abc",
    "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6c",
    "Svc_1.req-42",
    "a".repeat(CORRELATION_ID_MAX_LENGTH),
  ])("keeps the valid id %s", (header) => {
    expect(resolveCorrelationId(header)).toBe(header);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["too long", "a".repeat(CORRELATION_ID_MAX_LENGTH + 1)],
    ["500 chars", "a".repeat(500)],
    ["with a space", "abc def"],
    ["with a line break", "abc\ninjected"],
    ["with non-ASCII", "açaí"],
    ["with a slash", "a/b"],
    ["repeated header", ["abc", "def"]],
  ])("replaces a %s header by a new UUIDv7", (_case, header) => {
    expect(resolveCorrelationId(header)).toMatch(UUID_V7);
  });
});
