import { ZodValidationException } from "nestjs-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { validationErrorItemsOf } from "./validation-error-items";

describe("validationErrorItemsOf", () => {
  it("maps each Zod issue to { path, code, message } in dot-notation", () => {
    const { error } = z
      .object({ items: z.array(z.object({ sku: z.string() })) })
      .safeParse({ items: [{ sku: "a" }, { sku: 2 }] });

    expect(validationErrorItemsOf(new ZodValidationException(error))).toEqual([
      {
        code: "invalid_type",
        message: error?.issues[0]?.message,
        path: "items.1.sku",
      },
    ]);
  });

  it("uses an empty path for an issue at the root", () => {
    const { error } = z.object({}).safeParse("not-an-object");

    expect(validationErrorItemsOf(new ZodValidationException(error))).toEqual([
      { code: "invalid_type", message: expect.any(String), path: "" },
    ]);
  });

  it.each([
    ["no error", undefined],
    ["a non-object error", "boom"],
    ["an error without issues", new Error("x")],
    ["issues that are not an array", { issues: "x" }],
  ])("returns [] for %s", (_label, error) => {
    expect(validationErrorItemsOf(new ZodValidationException(error))).toEqual(
      []
    );
  });

  it("skips malformed issues and stringifies a non-array path", () => {
    const exception = new ZodValidationException({
      issues: [null, { code: "custom", message: "Bad", path: "x" }],
    });

    expect(validationErrorItemsOf(exception)).toEqual([
      { code: "custom", message: "Bad", path: "" },
    ]);
  });
});
