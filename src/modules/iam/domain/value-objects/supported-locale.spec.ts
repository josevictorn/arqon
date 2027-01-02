import { describe, expect, it } from "vitest";
import { UnsupportedLocaleError } from "../errors/user.errors";
import { SupportedLocale } from "./supported-locale";

describe("SupportedLocale", () => {
  it.each(["en", "pt-BR"])("accepts %s", (code) => {
    expect(SupportedLocale.create(code).value).toMatchObject({ value: code });
  });

  it.each(["", "pt", "pt-br", "EN", "es"])("refuses %j", (code) => {
    expect(SupportedLocale.create(code).value).toBeInstanceOf(
      UnsupportedLocaleError
    );
  });

  it("fails with 422 and without the refused value", () => {
    expect(SupportedLocale.create("es").value).toMatchObject({
      args: {},
      code: "IAM.UNSUPPORTED_LOCALE",
      httpStatus: 422,
    });
  });

  it("restores a persisted locale", () => {
    expect(SupportedLocale.restore("pt-BR").value).toBe("pt-BR");
  });
});
