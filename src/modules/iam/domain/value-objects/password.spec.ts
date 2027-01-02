import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { WeakPasswordError } from "../errors/user.errors";
import { Password } from "./password";

const passwordOf = (raw: string): Password => {
  const result = Password.create(raw);
  if (result.isLeft()) {
    throw new Error("Expected a valid password");
  }
  return result.value;
};

describe("Password", () => {
  it.each([8, 128])("accepts %i characters", (length) => {
    expect(Password.create("1".padEnd(length, "a")).isRight()).toBe(true);
  });

  it.each([0, 7, 129])("refuses %i characters", (length) => {
    const raw = "1".padEnd(length, "a").slice(0, length);

    expect(Password.create(raw).value).toBeInstanceOf(WeakPasswordError);
  });

  it("counts code points, not UTF-16 units", () => {
    expect(Password.create(`a1${"😀".repeat(5)}`).isLeft()).toBe(true);
    expect(Password.create(`a1${"😀".repeat(126)}`).isRight()).toBe(true);
  });

  it.each(["12345678", "abcdefgh", "!@#$%¨&*"])(
    "refuses %s, without a letter and a number",
    (raw) => {
      expect(Password.create(raw).value).toBeInstanceOf(WeakPasswordError);
    }
  );

  it("accepts letters and numbers outside ASCII", () => {
    expect(Password.create("пароль٣٤").isRight()).toBe(true);
  });

  it("preserves spaces, including at the ends", () => {
    expect(passwordOf("  my pass 1  ").plainText).toBe("  my pass 1  ");
  });

  it("fails with 422 and without the refused value", () => {
    expect(Password.create("short").value).toMatchObject({
      args: {},
      code: "IAM.WEAK_PASSWORD",
      httpStatus: 422,
    });
  });

  it("compares by plain text", () => {
    const password = passwordOf("s3cret-pass");

    expect(password.equals(passwordOf("s3cret-pass"))).toBe(true);
    expect(password.equals(passwordOf("other-pass-1"))).toBe(false);
    expect(password.equals()).toBe(false);
  });

  describe("does not reveal the plain text", () => {
    const secret = "s3cret-pass";
    const password = passwordOf(secret);

    it.each([
      ["String()", String(password)],
      ["a template literal", `${password}`],
      ["JSON.stringify", JSON.stringify({ input: { password } })],
      ["inspect", inspect(password)],
      ["inspect of a parent object", inspect({ input: { password } })],
    ])("in %s", (_name, output) => {
      expect(output).toContain("[REDACTED]");
      expect(output).not.toContain(secret);
    });

    it("in inspect without custom inspection, or in its own keys", () => {
      expect(
        inspect(password, { customInspect: false, showHidden: true })
      ).not.toContain(secret);
      expect(JSON.stringify({ ...password })).not.toContain(secret);
    });
  });
});
