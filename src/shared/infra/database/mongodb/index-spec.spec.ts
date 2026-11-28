import { describe, expect, it } from "vitest";
import { indexSpecDivergences } from "./index-spec";
import type { ViewIndex } from "./view-definition";

const UNIQUE: ViewIndex = {
  key: { slug: 1, tenantId: 1 },
  name: "tenant_slug_unique",
  unique: true,
};

/** What `listIndexes` returns for `UNIQUE`. */
const LISTED_UNIQUE = {
  key: { slug: 1, tenantId: 1 },
  name: "tenant_slug_unique",
  unique: true,
  v: 2,
};

describe("indexSpecDivergences", () => {
  it("returns nothing for the listed form of the declaration", () => {
    expect(indexSpecDivergences(UNIQUE, LISTED_UNIQUE)).toEqual([]);
  });

  it("accepts a Map key", () => {
    const declared: ViewIndex = {
      ...UNIQUE,
      key: new Map([
        ["slug", 1],
        ["tenantId", 1],
      ]),
    };

    expect(indexSpecDivergences(declared, LISTED_UNIQUE)).toEqual([]);
  });

  it.each<[string, ViewIndex["key"]]>([
    ["another field", { tenantId: 1 }],
    ["another direction", { slug: -1, tenantId: 1 }],
    // A Map keeps the order explicit (object literal keys get sorted by lint).
    [
      "another field order",
      new Map([
        ["tenantId", 1],
        ["slug", 1],
      ]),
    ],
  ])("flags the key on %s", (_case, key) => {
    expect(indexSpecDivergences({ ...UNIQUE, key }, LISTED_UNIQUE)).toEqual([
      "key",
    ]);
  });

  it("treats false booleans as absent", () => {
    const declared: ViewIndex = {
      hidden: false,
      key: { a: 1 },
      name: "a",
      sparse: false,
      unique: false,
    };

    expect(
      indexSpecDivergences(declared, { key: { a: 1 }, name: "a" })
    ).toEqual([]);
  });

  it("flags strict options present on one side only", () => {
    const declared: ViewIndex = { key: { a: 1 }, name: "a" };
    const existing = {
      expireAfterSeconds: 60,
      key: { a: 1 },
      name: "a",
      partialFilterExpression: { a: { $exists: true } },
      unique: true,
    };

    expect(indexSpecDivergences(declared, existing)).toEqual([
      "unique",
      "expireAfterSeconds",
      "partialFilterExpression",
    ]);
  });

  it("flags another TTL", () => {
    const declared: ViewIndex = {
      expireAfterSeconds: 3600,
      key: { expiresAt: 1 },
      name: "ttl",
    };
    const existing = {
      expireAfterSeconds: 60,
      key: { expiresAt: 1 },
      name: "ttl",
    };

    expect(indexSpecDivergences(declared, existing)).toEqual([
      "expireAfterSeconds",
    ]);
  });

  it("compares server-filled options only when declared", () => {
    const existing = {
      "2dsphereIndexVersion": 3,
      key: { location: "2dsphere" },
      name: "geo",
    };

    expect(
      indexSpecDivergences(
        { key: { location: "2dsphere" }, name: "geo" },
        existing
      )
    ).toEqual([]);
    expect(
      indexSpecDivergences(
        {
          "2dsphereIndexVersion": 2,
          key: { location: "2dsphere" },
          name: "geo",
        },
        existing
      )
    ).toEqual(["2dsphereIndexVersion"]);
  });

  describe("collation", () => {
    const declared: ViewIndex = {
      collation: { locale: "pt", strength: 2 },
      key: { name: 1 },
      name: "name_ci",
    };
    const listed = (collation?: object) => ({
      key: { name: 1 },
      name: "name_ci",
      ...(collation ? { collation } : {}),
    });

    it("compares only the declared fields of the full listed collation", () => {
      expect(
        indexSpecDivergences(
          declared,
          listed({ caseLevel: false, locale: "pt", strength: 2, version: "57" })
        )
      ).toEqual([]);
    });

    it("flags another collation field", () => {
      expect(
        indexSpecDivergences(declared, listed({ locale: "pt", strength: 3 }))
      ).toEqual(["collation"]);
    });

    it("flags a collation present on one side only", () => {
      expect(indexSpecDivergences(declared, listed())).toEqual(["collation"]);
      expect(
        indexSpecDivergences(
          { key: { name: 1 }, name: "name_ci" },
          listed({ locale: "pt" })
        )
      ).toEqual(["collation"]);
    });
  });
});
