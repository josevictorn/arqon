import { ValueObject } from "@/shared/core/domain/value-object";
import { type Either, left, right } from "@/shared/core/logic/either";
import { WeakPasswordError } from "../errors/user.errors";

const MIN_LENGTH = 8;
const MAX_LENGTH = 128;
const LETTER = /\p{L}/u;
const NUMBER = /\p{N}/u;

const REDACTED = "[REDACTED]";
/** Same symbol as `util.inspect.custom`, without importing Node into the domain. */
const NODE_INSPECT = Symbol.for("nodejs.util.inspect.custom");

/**
 * Plain-text password that satisfies the policy (INV-02). It exists only to be
 * hashed: never persist it. Spaces are preserved, including at the ends.
 *
 * The text lives in a `#private` field, not in `props`, so that serializing or
 * inspecting the object cannot reveal it. Read it only through `plainText`.
 */
export class Password extends ValueObject<object> {
  readonly #plainText: string;

  private constructor(plainText: string) {
    super({});
    this.#plainText = plainText;
  }

  static create(raw: string): Either<WeakPasswordError, Password> {
    const { length } = Array.from(raw);
    if (
      length < MIN_LENGTH ||
      length > MAX_LENGTH ||
      !LETTER.test(raw) ||
      !NUMBER.test(raw)
    ) {
      return left(new WeakPasswordError());
    }
    return right(new Password(raw));
  }

  get plainText(): string {
    return this.#plainText;
  }

  /** `props` is empty, so the inherited comparison would match any password. */
  override equals(other?: ValueObject<object>): boolean {
    return other instanceof Password && other.#plainText === this.#plainText;
  }

  override toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [NODE_INSPECT](): string {
    return REDACTED;
  }
}
