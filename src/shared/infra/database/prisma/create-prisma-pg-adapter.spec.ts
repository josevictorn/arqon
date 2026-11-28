import { PrismaPg } from "@prisma/adapter-pg";
import { describe, expect, it } from "vitest";
import {
  createPrismaPgAdapter,
  parsePgConnectionSettings,
} from "./create-prisma-pg-adapter";

const BASE = "postgresql://arqon_app:app@localhost:5432/arqon";

describe("parsePgConnectionSettings", () => {
  it("removes Prisma's ?schema= from the pg connection string", () => {
    expect(
      parsePgConnectionSettings(`${BASE}?schema=test_1_abc&sslmode=disable`)
    ).toEqual({
      connectionString: `${BASE}?sslmode=disable`,
      schema: "test_1_abc",
    });
  });

  it("keeps the URL as is when there is no schema", () => {
    expect(parsePgConnectionSettings(BASE)).toEqual({
      connectionString: BASE,
      schema: undefined,
    });
  });

  it.each(["Public", "a b", "x;DROP", "x -c role=postgres", "1abc"])(
    "rejects the unsafe schema %j",
    (schema) => {
      expect(() =>
        parsePgConnectionSettings(
          `${BASE}?schema=${encodeURIComponent(schema)}`
        )
      ).toThrow('Invalid "schema" parameter in DATABASE_URL');
    }
  );
});

describe("createPrismaPgAdapter", () => {
  it.each([BASE, `${BASE}?schema=public`])(
    "builds a pg driver adapter for %s",
    (url) => {
      expect(createPrismaPgAdapter(url)).toBeInstanceOf(PrismaPg);
    }
  );
});
