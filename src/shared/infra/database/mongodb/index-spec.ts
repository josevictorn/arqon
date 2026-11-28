import { isDeepStrictEqual } from "node:util";
import type { Document } from "mongodb";
import type { ViewIndex } from "./view-definition";

/**
 * Options compared both ways: present on one side only counts as divergence.
 * `false` is the server default for the booleans, so it equals "absent".
 */
const STRICT_OPTIONS = [
  "unique",
  "sparse",
  "hidden",
  "expireAfterSeconds",
  "partialFilterExpression",
] as const;

const FALSE_BY_DEFAULT = new Set<string>(["unique", "sparse", "hidden"]);

/**
 * Options compared only when declared: the server fills some of them in on
 * its own (e.g. `2dsphereIndexVersion`), so their absence in the declaration
 * is not a divergence.
 */
const DECLARED_ONLY_OPTIONS = [
  "weights",
  "default_language",
  "language_override",
  "textIndexVersion",
  "2dsphereIndexVersion",
  "bits",
  "min",
  "max",
  "bucketSize",
  "wildcardProjection",
  "storageEngine",
] as const;

const normalizeOption = (option: string, value: unknown): unknown =>
  FALSE_BY_DEFAULT.has(option) && value === false ? undefined : value;

/** Index key as ordered entries: `{ a: 1, b: -1 }` ≠ `{ b: -1, a: 1 }`. */
const keyEntries = (key: ViewIndex["key"] | Document): [string, unknown][] =>
  key instanceof Map ? [...key.entries()] : Object.entries(key);

/** The server returns the full collation; compare only the declared fields. */
const collationDiverges = (declared: ViewIndex, existing: Document) => {
  const existingCollation: unknown = existing.collation;
  if (declared.collation === undefined) {
    return existingCollation !== undefined;
  }
  if (typeof existingCollation !== "object" || existingCollation === null) {
    return true;
  }
  return Object.entries(declared.collation).some(
    ([field, value]) =>
      !isDeepStrictEqual((existingCollation as Document)[field], value)
  );
};

/**
 * Fields in which an existing index (as returned by `listIndexes`) differs
 * from its declaration. Empty = same specification.
 *
 * Text indexes are out of scope: the server stores their key as
 * `{ _fts: "text", _ftsx: 1 }`, so they always diverge from the declared key.
 */
export const indexSpecDivergences = (
  declared: ViewIndex,
  existing: Document
): string[] => {
  const declaredOptions: Document = declared;
  const divergences: string[] = [];

  if (!isDeepStrictEqual(keyEntries(declared.key), keyEntries(existing.key))) {
    divergences.push("key");
  }
  for (const option of STRICT_OPTIONS) {
    const want = normalizeOption(option, declaredOptions[option]);
    const have = normalizeOption(option, existing[option]);
    if (!isDeepStrictEqual(want, have)) {
      divergences.push(option);
    }
  }
  for (const option of DECLARED_ONLY_OPTIONS) {
    const want: unknown = declaredOptions[option];
    if (want !== undefined && !isDeepStrictEqual(want, existing[option])) {
      divergences.push(option);
    }
  }
  if (collationDiverges(declared, existing)) {
    divergences.push("collation");
  }
  return divergences;
};
