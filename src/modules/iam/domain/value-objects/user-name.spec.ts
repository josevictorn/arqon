import { describe, expect, it } from "vitest";
import { InvalidUserNameError } from "../errors/user.errors";
import { UserName } from "./user-name";

describe("UserName", () => {
  it("trims the ends and keeps inner spaces", () => {
    expect(UserName.create("  Ada Lovelace ").value).toMatchObject({
      value: "Ada Lovelace",
    });
  });

  it.each([2, 120])("accepts %i characters after trim", (length) => {
    expect(UserName.create(` ${"a".repeat(length)} `).isRight()).toBe(true);
  });

  it.each([0, 1, 121])("refuses %i characters after trim", (length) => {
    expect(UserName.create(` ${"a".repeat(length)} `).value).toBeInstanceOf(
      InvalidUserNameError
    );
  });

  it("counts code points, not UTF-16 units", () => {
    expect(UserName.create("😀").isLeft()).toBe(true);
    expect(UserName.create("😀".repeat(120)).isRight()).toBe(true);
  });

  it("fails with 422 and without the refused value", () => {
    expect(UserName.create("x").value).toMatchObject({
      args: {},
      code: "IAM.INVALID_USER_NAME",
      httpStatus: 422,
    });
  });

  it("restores a persisted name", () => {
    expect(UserName.restore("Ada").value).toBe("Ada");
  });
});
