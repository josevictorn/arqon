import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import type { User as UserRow } from "@/shared/infra/database/prisma/generated/client";
import { User } from "../../../../domain/entities/user";
import { Email } from "../../../../domain/value-objects/email";
import { SupportedLocale } from "../../../../domain/value-objects/supported-locale";
import { UserName } from "../../../../domain/value-objects/user-name";

/** The version is not mapped back: the repository decides what to write. */
export const toUserRow = (user: User): Omit<UserRow, "version"> => ({
  anonymizedAt: user.anonymizedAt,
  avatarKey: user.avatarKey,
  createdAt: user.createdAt,
  deletionRequestedAt: user.deletionRequestedAt,
  deletionScheduledFor: user.deletionScheduledFor,
  email: user.email.value,
  emailVerifiedAt: user.emailVerifiedAt,
  id: user.id.toString(),
  locale: user.locale.value,
  mfaTotpEnabledAt: user.mfaTotpEnabledAt,
  mfaTotpSecretEncrypted: user.mfaTotpSecretEncrypted,
  name: user.name.value,
  passwordHash: user.passwordHash,
  updatedAt: user.updatedAt,
});

export const toUser = ({
  email,
  id,
  locale,
  name,
  version,
  ...props
}: UserRow): User =>
  User.restore(
    {
      ...props,
      email: Email.restore(email),
      locale: SupportedLocale.restore(locale),
      name: UserName.restore(name),
    },
    UniqueEntityID.restore(id),
    version
  );
