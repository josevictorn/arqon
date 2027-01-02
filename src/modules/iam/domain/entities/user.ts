import { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { type Either, left, right } from "@/shared/core/logic/either";
import {
  InvalidAccountStateError,
  MfaAlreadyEnabledError,
  MfaNotEnabledError,
} from "../errors/user.errors";
import { Email } from "../value-objects/email";
import type { SupportedLocale } from "../value-objects/supported-locale";
import { UserName } from "../value-objects/user-name";

const DELETION_GRACE_PERIOD_MS = 15 * 24 * 60 * 60 * 1000;
const ANONYMIZED_NAME = "Deleted User";

export type UserStatus =
  | "UNVERIFIED"
  | "ACTIVE"
  | "PENDING_DELETION"
  | "ANONYMIZED";

export interface UserProps {
  readonly anonymizedAt: Date | null;
  readonly avatarKey: string | null;
  readonly createdAt: Date;
  readonly deletionRequestedAt: Date | null;
  readonly deletionScheduledFor: Date | null;
  readonly email: Email;
  readonly emailVerifiedAt: Date | null;
  readonly locale: SupportedLocale;
  readonly mfaTotpEnabledAt: Date | null;
  readonly mfaTotpSecretEncrypted: string | null;
  readonly name: UserName;
  readonly passwordHash: string | null;
  readonly updatedAt: Date;
}

export interface RegisterUserProps {
  readonly email: Email;
  readonly locale: SupportedLocale;
  readonly name: UserName;
  readonly passwordHash: string;
}

/** Only the given fields change. */
export interface UpdateUserProfileProps {
  readonly avatarKey?: string;
  readonly locale?: SupportedLocale;
  readonly name?: UserName;
}

/**
 * Identity account of a person. Its state changes only through the methods
 * below, which enforce the state machine of the `iam` spec (§1.2): a refused
 * transition returns `Left` and changes nothing.
 *
 * Every transition receives `now`; the entity never reads the clock. Checking
 * the current password, MFA codes and avatar ownership belongs to the use cases.
 */
export class User extends AggregateRoot<UserProps> {
  static register(props: RegisterUserProps, now: Date): User {
    return new User({
      anonymizedAt: null,
      avatarKey: null,
      createdAt: now,
      deletionRequestedAt: null,
      deletionScheduledFor: null,
      email: props.email,
      emailVerifiedAt: null,
      locale: props.locale,
      mfaTotpEnabledAt: null,
      mfaTotpSecretEncrypted: null,
      name: props.name,
      passwordHash: props.passwordHash,
      updatedAt: now,
    });
  }

  /** Rehydrates a persisted user (no validation). */
  static restore(props: UserProps, id: UniqueEntityID, version: number): User {
    return new User({ ...props }, id, version);
  }

  /** Derived from the timestamps; the most final state wins. */
  get status(): UserStatus {
    if (this.props.anonymizedAt !== null) {
      return "ANONYMIZED";
    }
    if (this.props.deletionRequestedAt !== null) {
      return "PENDING_DELETION";
    }
    return this.props.emailVerifiedAt === null ? "UNVERIFIED" : "ACTIVE";
  }

  get name(): UserName {
    return this.props.name;
  }

  get email(): Email {
    return this.props.email;
  }

  get passwordHash(): string | null {
    return this.props.passwordHash;
  }

  get avatarKey(): string | null {
    return this.props.avatarKey;
  }

  get locale(): SupportedLocale {
    return this.props.locale;
  }

  get emailVerifiedAt(): Date | null {
    return this.props.emailVerifiedAt;
  }

  get mfaTotpSecretEncrypted(): string | null {
    return this.props.mfaTotpSecretEncrypted;
  }

  get mfaTotpEnabledAt(): Date | null {
    return this.props.mfaTotpEnabledAt;
  }

  get deletionRequestedAt(): Date | null {
    return this.props.deletionRequestedAt;
  }

  get deletionScheduledFor(): Date | null {
    return this.props.deletionScheduledFor;
  }

  get anonymizedAt(): Date | null {
    return this.props.anonymizedAt;
  }

  get createdAt(): Date {
    return this.props.createdAt;
  }

  get updatedAt(): Date {
    return this.props.updatedAt;
  }

  verifyEmail(now: Date): Either<InvalidAccountStateError, void> {
    if (this.status !== "UNVERIFIED") {
      return left(new InvalidAccountStateError());
    }
    return this.change({ emailVerifiedAt: now }, now);
  }

  /** Allowed in every state but `ANONYMIZED`: a reset needs no active session. */
  changePassword(
    passwordHash: string,
    now: Date
  ): Either<InvalidAccountStateError, void> {
    if (this.status === "ANONYMIZED") {
      return left(new InvalidAccountStateError());
    }
    return this.change({ passwordHash }, now);
  }

  enableMfa(
    totpSecretEncrypted: string,
    now: Date
  ): Either<InvalidAccountStateError | MfaAlreadyEnabledError, void> {
    if (this.status !== "ACTIVE") {
      return left(new InvalidAccountStateError());
    }
    if (this.props.mfaTotpEnabledAt !== null) {
      return left(new MfaAlreadyEnabledError());
    }
    return this.change(
      { mfaTotpEnabledAt: now, mfaTotpSecretEncrypted: totpSecretEncrypted },
      now
    );
  }

  disableMfa(
    now: Date
  ): Either<InvalidAccountStateError | MfaNotEnabledError, void> {
    if (this.status !== "ACTIVE") {
      return left(new InvalidAccountStateError());
    }
    if (this.props.mfaTotpEnabledAt === null) {
      return left(new MfaNotEnabledError());
    }
    return this.change(
      { mfaTotpEnabledAt: null, mfaTotpSecretEncrypted: null },
      now
    );
  }

  updateProfile(
    profile: UpdateUserProfileProps,
    now: Date
  ): Either<InvalidAccountStateError, void> {
    if (this.status !== "ACTIVE") {
      return left(new InvalidAccountStateError());
    }
    return this.change(
      {
        avatarKey: profile.avatarKey ?? this.props.avatarKey,
        locale: profile.locale ?? this.props.locale,
        name: profile.name ?? this.props.name,
      },
      now
    );
  }

  /** Starts the 15-day grace period. */
  scheduleDeletion(now: Date): Either<InvalidAccountStateError, void> {
    if (this.status !== "ACTIVE") {
      return left(new InvalidAccountStateError());
    }
    return this.change(
      {
        deletionRequestedAt: now,
        deletionScheduledFor: new Date(
          now.getTime() + DELETION_GRACE_PERIOD_MS
        ),
      },
      now
    );
  }

  /** Allowed until the account is anonymized, even after the scheduled date. */
  cancelDeletion(now: Date): Either<InvalidAccountStateError, void> {
    if (this.status !== "PENDING_DELETION") {
      return left(new InvalidAccountStateError());
    }
    return this.change(
      { deletionRequestedAt: null, deletionScheduledFor: null },
      now
    );
  }

  /**
   * Erases the personal data for good. Refused before `deletionScheduledFor`,
   * so a faulty caller cannot shorten the grace period.
   */
  anonymize(now: Date): Either<InvalidAccountStateError, void> {
    const { deletionScheduledFor } = this.props;
    if (
      this.status !== "PENDING_DELETION" ||
      deletionScheduledFor === null ||
      now < deletionScheduledFor
    ) {
      return left(new InvalidAccountStateError());
    }
    return this.change(
      {
        anonymizedAt: now,
        avatarKey: null,
        email: Email.anonymized(this.id),
        mfaTotpEnabledAt: null,
        mfaTotpSecretEncrypted: null,
        name: UserName.restore(ANONYMIZED_NAME),
        passwordHash: null,
      },
      now
    );
  }

  private change(changes: Partial<UserProps>, now: Date): Either<never, void> {
    this.props = { ...this.props, ...changes, updatedAt: now };
    return right(undefined);
  }
}
