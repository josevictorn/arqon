import { ValueObject } from "@/shared/core/domain/value-object";
import { type Either, left, right } from "@/shared/core/logic/either";
import { UnsupportedLocaleError } from "../errors/user.errors";

const LOCALE_CODES = ["en", "pt-BR"] as const;

export type LocaleCode = (typeof LOCALE_CODES)[number];

interface SupportedLocaleProps {
  readonly value: LocaleCode;
}

/** Language the user prefers for the UI and transactional e-mails. */
export class SupportedLocale extends ValueObject<SupportedLocaleProps> {
  private constructor(value: LocaleCode) {
    super({ value });
  }

  static create(raw: string): Either<UnsupportedLocaleError, SupportedLocale> {
    const value = LOCALE_CODES.find((code) => code === raw);
    if (value === undefined) {
      return left(new UnsupportedLocaleError());
    }
    return right(new SupportedLocale(value));
  }

  /** Rehydrates a trusted value read from persistence (no validation). */
  static restore(value: string): SupportedLocale {
    return new SupportedLocale(value as LocaleCode);
  }

  get value(): LocaleCode {
    return this.props.value;
  }
}
