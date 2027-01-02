import { ValueObject } from "@/shared/core/domain/value-object";
import { type Either, left, right } from "@/shared/core/logic/either";
import { InvalidUserNameError } from "../errors/user.errors";

const MIN_LENGTH = 2;
const MAX_LENGTH = 120;

interface UserNameProps {
  readonly value: string;
}

/** Name of a person, trimmed. Length is counted in code points, as PostgreSQL does. */
export class UserName extends ValueObject<UserNameProps> {
  private constructor(value: string) {
    super({ value });
  }

  static create(raw: string): Either<InvalidUserNameError, UserName> {
    const value = raw.trim();
    const { length } = Array.from(value);
    if (length < MIN_LENGTH || length > MAX_LENGTH) {
      return left(new InvalidUserNameError());
    }
    return right(new UserName(value));
  }

  /** Rehydrates a trusted value read from persistence (no validation). */
  static restore(value: string): UserName {
    return new UserName(value);
  }

  get value(): string {
    return this.props.value;
  }
}
