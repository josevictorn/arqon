import { describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { InvalidEmailError } from "../errors/user.errors";
import { Email } from "./email";

const DOMAIN = "@example.com";
const emailOfLength = (length: number): string =>
  `${"a".repeat(length - DOMAIN.length)}${DOMAIN}`;

describe("Email", () => {
  it("normalizes surrounding spaces and upper case", () => {
    const result = Email.create("  Ada.Lovelace+News@Example.COM \n");

    expect(result.isRight()).toBe(true);
    expect(result.value).toMatchObject({
      value: "ada.lovelace+news@example.com",
    });
  });

  it.each([
    "a@b.co",
    "o'brien@example.com",
    "first_last@mail.my-company.com.br",
    "a@xn--bcher-kva.example",
  ])("accepts %s", (raw) => {
    expect(Email.create(raw).isRight()).toBe(true);
  });

  it.each([
    "",
    "   ",
    "plain",
    "@example.com",
    "ada@",
    "ada@localhost",
    "ada@@example.com",
    "ada@b@example.com",
    "ada lovelace@example.com",
    ".ada@example.com",
    "ada.@example.com",
    "ada..l@example.com",
    "ada@.example.com",
    "ada@example.com.",
    "ada@example..com",
    "ada@-example.com",
    "ada@example-.com",
    "ada@exam_ple.com",
    "adá@example.com",
    '"ada"@example.com',
    "ada@example.com\nbcc@example.com",
  ])("refuses the malformed address %j", (raw) => {
    expect(Email.create(raw).value).toBeInstanceOf(InvalidEmailError);
  });

  it("accepts 254 characters and refuses 255", () => {
    expect(Email.create(emailOfLength(254)).isRight()).toBe(true);
    expect(Email.create(emailOfLength(255)).value).toBeInstanceOf(
      InvalidEmailError
    );
  });

  it.each(["ada@deleted.invalid", " Deleted+1@DELETED.Invalid "])(
    "refuses the reserved domain in %j",
    (raw) => {
      expect(Email.create(raw).value).toBeInstanceOf(InvalidEmailError);
    }
  );

  it("does not expose the refused value in the error", () => {
    expect(Email.create("secret-address").value).toMatchObject({
      args: {},
      code: "IAM.INVALID_EMAIL",
      httpStatus: 422,
    });
  });

  it("builds the reserved address of an anonymized user", () => {
    const userId = UniqueEntityID.create();

    expect(Email.anonymized(userId).value).toBe(
      `deleted+${userId.toValue()}@deleted.invalid`
    );
  });

  it("restores a persisted address, including an anonymized one", () => {
    const anonymized = Email.anonymized(UniqueEntityID.create());

    expect(Email.restore(anonymized.value).equals(anonymized)).toBe(true);
  });

  it("compares by normalized value", () => {
    const email = Email.restore("ada@example.com");

    expect(Email.create("ADA@example.com").value).toEqual(email);
    expect(email.equals(Email.restore("bob@example.com"))).toBe(false);
  });
});
