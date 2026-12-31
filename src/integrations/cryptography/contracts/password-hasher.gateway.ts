/** One-way password hashing for use cases (T5.01a). */
export abstract class PasswordHasherGateway {
  /** A salted hash of `plain`: two calls never return the same text. */
  abstract hash(plain: string): Promise<string>;

  /** Whether `plain` produced `hash`. A malformed `hash` is `false`, not an error. */
  abstract verify(plain: string, hash: string): Promise<boolean>;
}
