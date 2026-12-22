import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";
import { fullTestName, seedFromName } from "./faker-seed";

describe("faker-seed", () => {
  it("joins the suite names, outermost first, skipping empty ones", () => {
    const task = {
      name: "it",
      suite: { name: "inner", suite: { name: "outer", suite: { name: "" } } },
    };

    expect(fullTestName(task)).toBe("outer > inner > it");
  });

  it("derives a stable 32-bit seed from the name", () => {
    expect(seedFromName("a > b")).toBe(seedFromName("a > b"));
    expect(seedFromName("a > b")).not.toBe(seedFromName("a > c"));
    expect(seedFromName("x")).toBeGreaterThanOrEqual(0);
    expect(seedFromName("x")).toBeLessThan(2 ** 32);
  });

  it("seeds faker before each test from its full name", ({ task }) => {
    const drawn = faker.string.alphanumeric(16);
    faker.seed(seedFromName(fullTestName(task)));

    expect(faker.string.alphanumeric(16)).toBe(drawn);
  });
});
