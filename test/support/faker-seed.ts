import { createHash } from "node:crypto";
import { faker } from "@faker-js/faker";
import { beforeEach } from "vitest";

interface NamedTask {
  readonly name: string;
  readonly suite?: NamedTask | undefined;
}

/** `describe > … > it` names, outermost first. */
export const fullTestName = (task: NamedTask): string => {
  const names: string[] = [];
  for (let current: NamedTask | undefined = task; current; ) {
    if (current.name) {
      names.unshift(current.name);
    }
    current = current.suite;
  }
  return names.join(" > ");
};

/** First 32 bits of the name's SHA-256: the same name, the same seed. */
export const seedFromName = (name: string): number =>
  createHash("sha256").update(name).digest().readUInt32BE(0);

/**
 * Seeds `faker` before every test from its full name (T3.11): a test gets
 * the same data on every run and adding a test does not change the data of
 * the others. Call `faker.seed(n)` inside a test to pin a different one.
 */
export const seedFakerPerTest = (): void => {
  beforeEach(({ task }) => {
    faker.seed(seedFromName(fullTestName(task)));
  });
};
