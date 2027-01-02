import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import type { Either } from "@/shared/core/logic/either";
import type { User } from "../../domain/entities/user";
import type { EmailAlreadyInUseError } from "../../domain/errors/user.errors";

/** Write side (PostgreSQL). Users are global data: no `organizationId`. */
export abstract class UsersRepository {
  abstract findById(id: UniqueEntityID): Promise<User | null>;

  /**
   * Inserts a new user. The unique index decides, not a previous lookup, so
   * simultaneous sign-ups are safe. A `Left` aborts the PostgreSQL
   * transaction: return it from `uow.execute`, without other queries.
   */
  abstract create(user: User): Promise<Either<EmailAlreadyInUseError, void>>;

  /**
   * Updates a user read before, only at the version it was read. A conflict
   * reaches the use case as the `ConcurrencyError` of the `UnitOfWork`.
   */
  abstract save(user: User): Promise<void>;
}
