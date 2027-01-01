import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { LOCALES_PATH } from "./i18n-config.module";

/**
 * Guards the rule "every key exists in `en` and `pt-BR`" (AGENTS.md):
 * same keys in both languages, every literal `i18nKey` in `src/` translated,
 * and the same placeholders in both languages.
 */

const LANGUAGES = ["en", "pt-BR"] as const;
type Language = (typeof LANGUAGES)[number];

/** Flattened dictionary: `errors.common.resource_not_found` → message. */
type Dictionary = ReadonlyMap<string, string>;
type Dictionaries = Readonly<Record<Language, Dictionary>>;

interface CodeKey {
  readonly file: string;
  readonly key: string;
}

const SRC_PATH = resolve(LOCALES_PATH, "../../../..");
const JSON_EXTENSION = /\.json$/u;
const TS_SOURCE = /(?<!\.spec|\.int-spec)\.ts$/u;
const I18N_KEY_LITERAL = /i18nKey:\s*["'`](?<key>errors\.[^"'`]+)["'`]/gu;
const PLACEHOLDER = /\{(?<name>\w+)\}/gu;

const filesUnder = (dir: string, pattern: RegExp): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && pattern.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name));

const flatten = (
  prefix: string,
  value: unknown,
  into: Map<string, string>
): void => {
  if (typeof value === "string") {
    into.set(prefix, value);
    return;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`"${prefix}" must be a string or an object`);
  }
  for (const [name, child] of Object.entries(value)) {
    flatten(`${prefix}.${name}`, child, into);
  }
};

/** Mirrors the `nestjs-i18n` loader: `<lang>/errors/common.json` → `errors.common.*`. */
const loadDictionary = (language: Language): Dictionary => {
  const languagePath = join(LOCALES_PATH, language);
  const dictionary = new Map<string, string>();
  for (const file of filesUnder(languagePath, JSON_EXTENSION)) {
    const prefix = relative(languagePath, file)
      .replace(JSON_EXTENSION, "")
      .split(sep)
      .join(".");
    flatten(prefix, JSON.parse(readFileSync(file, "utf8")), dictionary);
  }
  return dictionary;
};

/** Literal `i18nKey: "errors.…"` values; dynamic keys are invisible here, so keep them literal. */
const extractCodeKeys = (file: string, source: string): CodeKey[] =>
  [...source.matchAll(I18N_KEY_LITERAL)].flatMap((match) =>
    match.groups?.key === undefined ? [] : [{ file, key: match.groups.key }]
  );

const loadCodeKeys = (): CodeKey[] =>
  filesUnder(SRC_PATH, TS_SOURCE).flatMap((file) =>
    extractCodeKeys(relative(SRC_PATH, file), readFileSync(file, "utf8"))
  );

const placeholdersOf = (message: string): string =>
  [
    ...new Set(
      [...message.matchAll(PLACEHOLDER)].map((match) => match.groups?.name)
    ),
  ]
    .sort()
    .join(", ");

const findLocaleProblems = (
  dictionaries: Dictionaries,
  codeKeys: readonly CodeKey[]
): string[] => {
  const problems: string[] = [];
  const allKeys = new Set(
    LANGUAGES.flatMap((language) => [...dictionaries[language].keys()])
  );

  for (const key of [...allKeys].sort()) {
    const missingIn = LANGUAGES.filter(
      (language) => !dictionaries[language].has(key)
    );
    if (missingIn.length > 0) {
      problems.push(`"${key}" is missing in ${missingIn.join(", ")}`);
      continue;
    }
    const placeholders = LANGUAGES.map((language) =>
      placeholdersOf(dictionaries[language].get(key) ?? "")
    );
    if (new Set(placeholders).size > 1) {
      const detail = LANGUAGES.map(
        (language, index) => `${language}: {${placeholders[index]}}`
      ).join(" vs ");
      problems.push(`"${key}" has different placeholders (${detail})`);
    }
  }

  for (const { file, key } of codeKeys) {
    if (!allKeys.has(key)) {
      problems.push(`"${key}" (used in ${file}) has no translation`);
    }
  }

  return problems;
};

const dictionaryOf = (entries: Record<string, string>): Dictionary =>
  new Map(Object.entries(entries));

describe("i18n locales", () => {
  const dictionaries: Dictionaries = {
    en: loadDictionary("en"),
    "pt-BR": loadDictionary("pt-BR"),
  };
  const codeKeys = loadCodeKeys();

  it("finds the dictionaries and the i18nKey literals in src", () => {
    expect(dictionaries.en.get("errors.common.resource_not_found")).toBe(
      "{resource} '{id}' was not found."
    );
    expect(codeKeys).toContainEqual({
      file: join("shared", "core", "errors", "common-errors.ts"),
      key: "errors.common.resource_not_found",
    });
  });

  it("has the same keys and placeholders in en and pt-BR, and translates every i18nKey in src", () => {
    expect(findLocaleProblems(dictionaries, codeKeys)).toEqual([]);
  });
});

describe("findLocaleProblems", () => {
  const ok = dictionaryOf({ "errors.x.a": "A {id}" });

  it("reports a key that exists only in en", () => {
    expect(
      findLocaleProblems(
        {
          en: dictionaryOf({ "errors.x.a": "A {id}", "errors.x.b": "B" }),
          "pt-BR": ok,
        },
        []
      )
    ).toEqual(['"errors.x.b" is missing in pt-BR']);
  });

  it("reports an e-mail text that exists only in pt-BR", () => {
    expect(
      findLocaleProblems(
        {
          en: loadDictionary("en"),
          "pt-BR": new Map([
            ...loadDictionary("pt-BR"),
            ["emails.iam.only_here", "Só aqui"],
          ]),
        },
        []
      )
    ).toEqual(['"emails.iam.only_here" is missing in en']);
  });

  it("reports an i18nKey from the code without translation", () => {
    expect(
      findLocaleProblems({ en: ok, "pt-BR": ok }, [
        { file: "x.ts", key: "errors.x.c" },
      ])
    ).toEqual(['"errors.x.c" (used in x.ts) has no translation']);
  });

  it("reports placeholders that differ between languages", () => {
    expect(
      findLocaleProblems(
        { en: ok, "pt-BR": dictionaryOf({ "errors.x.a": "A {identifier}" }) },
        []
      )
    ).toEqual([
      '"errors.x.a" has different placeholders (en: {id} vs pt-BR: {identifier})',
    ]);
  });

  it("ignores placeholder order and repetition", () => {
    expect(
      findLocaleProblems(
        {
          en: dictionaryOf({ "errors.x.a": "{a} {b}" }),
          "pt-BR": dictionaryOf({ "errors.x.a": "{b} {a} {b}" }),
        },
        []
      )
    ).toEqual([]);
  });
});

describe("extractCodeKeys", () => {
  it("reads single, double and backtick quoted literals", () => {
    const source = [
      'i18nKey: "errors.a.one",',
      "i18nKey: 'errors.a.two',",
      "i18nKey:`errors.a.three`,",
      'i18nKey: "not.an.error.key",',
    ].join("\n");

    expect(extractCodeKeys("f.ts", source).map(({ key }) => key)).toEqual([
      "errors.a.one",
      "errors.a.two",
      "errors.a.three",
    ]);
  });
});
