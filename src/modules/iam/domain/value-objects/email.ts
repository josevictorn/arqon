import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { ValueObject } from "@/shared/core/domain/value-object";
import { type Either, left, right } from "@/shared/core/logic/either";
import { InvalidEmailError } from "../errors/user.errors";

const MAX_LENGTH = 254;
/** Reserved for anonymized accounts; `.invalid` never receives mail (RFC 2606). */
const ANONYMIZED_DOMAIN = "deleted.invalid";

/**
 * Simplified RFC 5322, applied after normalization: dot-separated atoms, `@`
 * and an ASCII domain with at least one dot. No quoted or accented addresses.
 */
const EMAIL_FORMAT =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9]+(?:-+[a-z0-9]+)*(?:\.[a-z0-9]+(?:-+[a-z0-9]+)*)+$/u;

interface EmailProps {
  readonly value: string;
}

/** Normalized e-mail address (trimmed, lower case). */
export class Email extends ValueObject<EmailProps> {
  private constructor(value: string) {
    super({ value });
  }

  static create(raw: string): Either<InvalidEmailError, Email> {
    const value = raw.trim().toLowerCase();
    if (
      value.length > MAX_LENGTH ||
      !EMAIL_FORMAT.test(value) ||
      value.endsWith(`@${ANONYMIZED_DOMAIN}`)
    ) {
      return left(new InvalidEmailError());
    }
    return right(new Email(value));
  }

  /** Address that replaces the real one when the account is anonymized. */
  static anonymized(userId: UniqueEntityID): Email {
    return new Email(`deleted+${userId.toValue()}@${ANONYMIZED_DOMAIN}`);
  }

  /** Rehydrates a trusted value read from persistence (no validation). */
  static restore(value: string): Email {
    return new Email(value);
  }

  get value(): string {
    return this.props.value;
  }
}
