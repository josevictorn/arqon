import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";
import { Email } from "@/modules/iam/domain/value-objects/email";
import { UserName } from "@/modules/iam/domain/value-objects/user-name";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { makeUser } from "./user.factory";

describe("makeUser", () => {
  it("builds the same user, id included, from the same seed", () => {
    faker.seed(42);
    const first = makeUser();
    faker.seed(42);
    const second = makeUser();

    expect(second).toEqual(first);
    expect(makeUser()).not.toEqual(first);
  });

  it("builds an active user that the domain accepts", () => {
    for (let index = 0; index < 50; index += 1) {
      const user = makeUser();

      expect(user.status).toBe("ACTIVE");
      expect(Email.create(user.email.value).value).toEqual(user.email);
      expect(UserName.create(user.name.value).value).toEqual(user.name);
    }
  });

  it("applies overrides on top of the generated data", () => {
    const id = UniqueEntityID.create();

    const user = makeUser({ emailVerifiedAt: null, id, version: 3 });

    expect(user.id).toBe(id);
    expect(user.version).toBe(3);
    expect(user.status).toBe("UNVERIFIED");
  });
});
