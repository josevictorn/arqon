import type { ArgumentsHost } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { I18nService } from "nestjs-i18n";
import { beforeAll, describe, expect, it } from "vitest";
import { I18nConfigModule } from "./i18n-config.module";
import {
  NestI18nErrorMessageTranslator,
  toInterpolationArgs,
} from "./nest-i18n-error-message-translator";

/** HTTP host whose request carries the language resolved by the i18n middleware. */
const hostWithLanguage = (lang?: string): ArgumentsHost =>
  ({
    getType: () => "http",
    switchToHttp: () => ({
      getRequest: () => (lang === undefined ? {} : { i18nContext: { lang } }),
    }),
  }) as unknown as ArgumentsHost;

const NOT_FOUND = {
  args: { id: "u-1", resource: "User" },
  i18nKey: "errors.common.resource_not_found",
} as const;

describe("NestI18nErrorMessageTranslator", () => {
  let translator: NestI18nErrorMessageTranslator;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [I18nConfigModule],
    }).compile();
    await moduleRef.init();
    translator = new NestI18nErrorMessageTranslator(moduleRef.get(I18nService));
  });

  it("translates into pt-BR and interpolates the args", () => {
    expect(translator.translate(NOT_FOUND, hostWithLanguage("pt-BR"))).toBe(
      "User 'u-1' não foi encontrado."
    );
  });

  it("translates into en and interpolates the args", () => {
    expect(translator.translate(NOT_FOUND, hostWithLanguage("en"))).toBe(
      "User 'u-1' was not found."
    );
  });

  it("falls back to en when the request has no resolved language", () => {
    expect(translator.translate(NOT_FOUND, hostWithLanguage())).toBe(
      "User 'u-1' was not found."
    );
  });

  it("falls back to en for an unsupported language", () => {
    expect(translator.translate(NOT_FOUND, hostWithLanguage("fr"))).toBe(
      "User 'u-1' was not found."
    );
  });

  it("maps a pt region other than BR to pt-BR", () => {
    expect(translator.translate(NOT_FOUND, hostWithLanguage("pt-PT"))).toBe(
      "User 'u-1' não foi encontrado."
    );
  });

  it("renders a null arg as an empty string", () => {
    expect(
      translator.translate(
        { ...NOT_FOUND, args: { id: null, resource: "User" } },
        hostWithLanguage("en")
      )
    ).toBe("User '' was not found.");
  });

  it("returns the key itself when no translation exists", () => {
    expect(
      translator.translate(
        { args: {}, i18nKey: "errors.common.does_not_exist" },
        hostWithLanguage("pt-BR")
      )
    ).toBe("errors.common.does_not_exist");
  });
});

describe("toInterpolationArgs", () => {
  it("stringifies every value and turns null into an empty string", () => {
    expect(
      toInterpolationArgs({ active: false, limit: 5, name: "x", none: null })
    ).toEqual({ active: "false", limit: "5", name: "x", none: "" });
  });
});
