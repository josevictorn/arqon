import { faker } from "@faker-js/faker";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";

const hex = (length: number) =>
  faker.string.hexadecimal({ casing: "lower", length, prefix: "" });

/**
 * A well-formed UUIDv7 (RFC 9562) drawn from `faker`, so it follows the seed
 * of the test (`UniqueEntityID.create()` does not). Factories use it for ids;
 * the domain keeps generating its own with `UniqueEntityID.create()`.
 */
export const fakeUuidV7 = (): string => {
  const timestamp = faker.date
    .between({ from: "2025-01-01T00:00:00Z", to: "2026-12-31T23:59:59Z" })
    .getTime()
    .toString(16)
    .padStart(12, "0");
  const variant = faker.helpers.arrayElement(["8", "9", "a", "b"]);
  return [
    timestamp.slice(0, 8),
    timestamp.slice(8, 12),
    `7${hex(3)}`,
    `${variant}${hex(3)}`,
    hex(12),
  ].join("-");
};

/** `fakeUuidV7()` as a domain id. */
export const fakeEntityId = (): UniqueEntityID =>
  UniqueEntityID.restore(fakeUuidV7());
