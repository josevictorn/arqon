import { faker } from "@faker-js/faker";
import { User, type UserProps } from "@/modules/iam/domain/entities/user";
import { Email } from "@/modules/iam/domain/value-objects/email";
import { SupportedLocale } from "@/modules/iam/domain/value-objects/supported-locale";
import { UserName } from "@/modules/iam/domain/value-objects/user-name";
import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { fakeEntityId } from "./fake-ids";

export interface UserOverrides extends Partial<UserProps> {
  readonly id?: UniqueEntityID;
  readonly version?: number;
}

/** An `ACTIVE` user without MFA; override the timestamps for other states. */
export const makeUser = (overrides: UserOverrides = {}): User => {
  const { id, version = 1, ...props } = overrides;
  const createdAt = faker.date.between({
    from: "2025-01-01T00:00:00Z",
    to: "2025-12-31T23:59:59Z",
  });
  return User.restore(
    {
      anonymizedAt: null,
      avatarKey: null,
      createdAt,
      deletionRequestedAt: null,
      deletionScheduledFor: null,
      email: Email.restore(faker.internet.email().toLowerCase()),
      emailVerifiedAt: createdAt,
      locale: SupportedLocale.restore("pt-BR"),
      mfaTotpEnabledAt: null,
      mfaTotpSecretEncrypted: null,
      name: UserName.restore(faker.person.fullName()),
      passwordHash: `hash-${faker.string.alphanumeric(16)}`,
      updatedAt: createdAt,
      ...props,
    },
    id ?? fakeEntityId(),
    version
  );
};
