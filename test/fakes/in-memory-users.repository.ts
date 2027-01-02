import type { UsersRepository } from "@/modules/iam/application/repositories/users.repository";
import { User } from "@/modules/iam/domain/entities/user";
import { EmailAlreadyInUseError } from "@/modules/iam/domain/errors/user.errors";
import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { type Either, left, right } from "@/shared/core/logic/either";
import { OptimisticLockException } from "@/shared/infra/database/optimistic-lock.exception";
import { InMemoryRepository } from "@/test/support/in-memory-repository";
import { settle } from "@/test/support/settle";

/** A new `User` with the same data, as a row read from the database would be. */
const copyOf = (user: User, version: number): User =>
  User.restore(
    {
      anonymizedAt: user.anonymizedAt,
      avatarKey: user.avatarKey,
      createdAt: user.createdAt,
      deletionRequestedAt: user.deletionRequestedAt,
      deletionScheduledFor: user.deletionScheduledFor,
      email: user.email,
      emailVerifiedAt: user.emailVerifiedAt,
      locale: user.locale,
      mfaTotpEnabledAt: user.mfaTotpEnabledAt,
      mfaTotpSecretEncrypted: user.mfaTotpSecretEncrypted,
      name: user.name,
      passwordHash: user.passwordHash,
      updatedAt: user.updatedAt,
    },
    user.id,
    version
  );

/**
 * Stores copies, unlike its base: a change to a `User` only persists through
 * `save`, and the version advances on each write (ADR-0030, 3A).
 */
export class InMemoryUsersRepository
  extends InMemoryRepository<User>
  implements UsersRepository
{
  findById(id: UniqueEntityID): Promise<User | null> {
    const stored = this.findStoredById(id.toString());
    return Promise.resolve(
      stored === null ? null : copyOf(stored, stored.version)
    );
  }

  create(user: User): Promise<Either<EmailAlreadyInUseError, void>> {
    return settle(() => {
      const id = user.id.toString();
      if (this.items.has(id)) {
        throw new Error(`User ${id} already exists.`);
      }
      if (this.all.some(({ email }) => email.equals(user.email))) {
        return left(new EmailAlreadyInUseError());
      }
      this.items.set(id, copyOf(user, 1));
      return right(undefined);
    });
  }

  override save(user: User): Promise<void> {
    return settle(() => {
      const id = user.id.toString();
      if (this.findStoredById(id)?.version !== user.version) {
        throw new OptimisticLockException("User", id, user.version);
      }
      this.items.set(id, copyOf(user, user.version + 1));
    });
  }
}
