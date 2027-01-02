import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DomainError } from "@/shared/core/errors/domain-error";
import type { Either } from "@/shared/core/logic/either";
import { makeUser, type UserOverrides } from "@/test/factories/user.factory";
import {
  InvalidAccountStateError,
  MfaAlreadyEnabledError,
  MfaNotEnabledError,
} from "../errors/user.errors";
import { Email } from "../value-objects/email";
import { SupportedLocale } from "../value-objects/supported-locale";
import { UserName } from "../value-objects/user-name";
import { User, type UserStatus } from "./user";

const REQUESTED_AT = new Date("2026-03-01T10:20:30.456Z");
const SCHEDULED_FOR = new Date("2026-03-16T10:20:30.456Z");
/** Later than `SCHEDULED_FOR`, so that only the state decides in the table. */
const NOW = new Date("2026-04-01T12:00:00.000Z");

const STATES: Record<UserStatus, UserOverrides> = {
  ACTIVE: {},
  ANONYMIZED: {
    anonymizedAt: SCHEDULED_FOR,
    deletionRequestedAt: REQUESTED_AT,
    deletionScheduledFor: SCHEDULED_FOR,
  },
  PENDING_DELETION: {
    deletionRequestedAt: REQUESTED_AT,
    deletionScheduledFor: SCHEDULED_FOR,
  },
  UNVERIFIED: { emailVerifiedAt: null },
};
const STATUSES = Object.keys(STATES) as UserStatus[];

const MFA_ENABLED: UserOverrides = {
  mfaTotpEnabledAt: REQUESTED_AT,
  mfaTotpSecretEncrypted: "encrypted-secret",
};

interface Transition {
  /** States that allow it, each with the state it leads to. */
  readonly allowed: Partial<Record<UserStatus, UserStatus>>;
  readonly given?: UserOverrides;
  readonly name: string;
  readonly run: (user: User, now: Date) => Either<DomainError, void>;
}

const TRANSITIONS: readonly Transition[] = [
  {
    allowed: { UNVERIFIED: "ACTIVE" },
    name: "verifyEmail",
    run: (user, now) => user.verifyEmail(now),
  },
  {
    allowed: {
      ACTIVE: "ACTIVE",
      PENDING_DELETION: "PENDING_DELETION",
      UNVERIFIED: "UNVERIFIED",
    },
    name: "changePassword",
    run: (user, now) => user.changePassword("new-hash", now),
  },
  {
    allowed: { ACTIVE: "ACTIVE" },
    name: "enableMfa",
    run: (user, now) => user.enableMfa("encrypted-secret", now),
  },
  {
    allowed: { ACTIVE: "ACTIVE" },
    given: MFA_ENABLED,
    name: "disableMfa",
    run: (user, now) => user.disableMfa(now),
  },
  {
    allowed: { ACTIVE: "ACTIVE" },
    name: "updateProfile",
    run: (user, now) =>
      user.updateProfile({ name: UserName.restore("New Name") }, now),
  },
  {
    allowed: { ACTIVE: "PENDING_DELETION" },
    name: "scheduleDeletion",
    run: (user, now) => user.scheduleDeletion(now),
  },
  {
    allowed: { PENDING_DELETION: "ACTIVE" },
    name: "cancelDeletion",
    run: (user, now) => user.cancelDeletion(now),
  },
  {
    allowed: { PENDING_DELETION: "ANONYMIZED" },
    name: "anonymize",
    run: (user, now) => user.anonymize(now),
  },
];

const CASES = TRANSITIONS.flatMap((transition) =>
  STATUSES.map((from) => ({
    from,
    name: transition.name,
    to: transition.allowed[from],
    transition,
  }))
);

const copyOf = (user: User): User =>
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
    user.version
  );

describe("User", () => {
  // Any date read from the clock instead of `now` would be in 2001.
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2001-01-01T00:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("registers an unverified account, dated by the given instant", () => {
    const email = Email.restore("ada@example.com");
    const locale = SupportedLocale.restore("en");
    const name = UserName.restore("Ada");

    const user = User.register(
      { email, locale, name, passwordHash: "hash" },
      NOW
    );

    expect(user).toMatchObject({
      anonymizedAt: null,
      avatarKey: null,
      createdAt: NOW,
      deletionRequestedAt: null,
      deletionScheduledFor: null,
      email,
      emailVerifiedAt: null,
      locale,
      mfaTotpEnabledAt: null,
      mfaTotpSecretEncrypted: null,
      name,
      passwordHash: "hash",
      status: "UNVERIFIED",
      updatedAt: NOW,
      version: 0,
    });
  });

  it.each(STATUSES)("derives the status %s from the timestamps", (status) => {
    expect(makeUser(STATES[status]).status).toBe(status);
  });

  describe("state machine", () => {
    it.each(CASES.filter(({ to }) => to !== undefined))(
      "$name is allowed in $from and leads to $to",
      ({ from, to, transition }) => {
        const user = makeUser({ ...transition.given, ...STATES[from] });

        expect(transition.run(user, NOW).isRight()).toBe(true);
        expect(user.status).toBe(to);
        expect(user.updatedAt).toEqual(NOW);
      }
    );

    it.each(CASES.filter(({ to }) => to === undefined))(
      "$name is refused in $from and changes nothing",
      ({ from, transition }) => {
        const user = makeUser({ ...transition.given, ...STATES[from] });
        const before = copyOf(user);

        expect(transition.run(user, NOW).value).toBeInstanceOf(
          InvalidAccountStateError
        );
        expect(user).toEqual(before);
      }
    );
  });

  it("records when the e-mail was verified", () => {
    const user = makeUser(STATES.UNVERIFIED);

    user.verifyEmail(NOW);

    expect(user.emailVerifiedAt).toEqual(NOW);
  });

  it("replaces the password hash", () => {
    const user = makeUser();

    user.changePassword("new-hash", NOW);

    expect(user.passwordHash).toBe("new-hash");
  });

  describe("MFA", () => {
    it("stores the encrypted secret and the date, and clears both", () => {
      const user = makeUser();

      user.enableMfa("encrypted-secret", NOW);
      expect(user.mfaTotpSecretEncrypted).toBe("encrypted-secret");
      expect(user.mfaTotpEnabledAt).toEqual(NOW);

      user.disableMfa(NOW);
      expect(user.mfaTotpSecretEncrypted).toBeNull();
      expect(user.mfaTotpEnabledAt).toBeNull();
    });

    it("refuses to enable it twice and keeps the current secret", () => {
      const user = makeUser(MFA_ENABLED);

      expect(user.enableMfa("other-secret", NOW).value).toBeInstanceOf(
        MfaAlreadyEnabledError
      );
      expect(user.mfaTotpSecretEncrypted).toBe("encrypted-secret");
    });

    it("refuses to disable it when it is not active", () => {
      expect(makeUser().disableMfa(NOW).value).toBeInstanceOf(
        MfaNotEnabledError
      );
    });
  });

  describe("updateProfile", () => {
    it("changes every given field", () => {
      const user = makeUser();
      const profile = {
        avatarKey: "avatars/key.png",
        locale: SupportedLocale.restore("en"),
        name: UserName.restore("New Name"),
      };

      user.updateProfile(profile, NOW);

      expect(user).toMatchObject(profile);
    });

    it("keeps the fields that were not given", () => {
      const user = makeUser({ avatarKey: "avatars/key.png" });
      const { locale, name } = user;

      user.updateProfile({}, NOW);

      expect(user).toMatchObject({
        avatarKey: "avatars/key.png",
        locale,
        name,
      });
    });
  });

  describe("deletion", () => {
    it("is scheduled for exactly 15 days later", () => {
      const user = makeUser();

      user.scheduleDeletion(REQUESTED_AT);

      expect(user.deletionRequestedAt).toEqual(REQUESTED_AT);
      expect(user.deletionScheduledFor).toEqual(SCHEDULED_FOR);
    });

    it("clears both dates when canceled", () => {
      const user = makeUser(STATES.PENDING_DELETION);

      user.cancelDeletion(NOW);

      expect(user.deletionRequestedAt).toBeNull();
      expect(user.deletionScheduledFor).toBeNull();
    });

    it("is refused one millisecond before the scheduled date, and allowed on it", () => {
      const user = makeUser(STATES.PENDING_DELETION);
      const tooEarly = new Date(SCHEDULED_FOR.getTime() - 1);

      expect(user.anonymize(tooEarly).value).toBeInstanceOf(
        InvalidAccountStateError
      );
      expect(user.status).toBe("PENDING_DELETION");
      expect(user.anonymize(SCHEDULED_FOR).isRight()).toBe(true);
    });

    it("is refused when the scheduled date is missing", () => {
      const user = makeUser({ deletionRequestedAt: REQUESTED_AT });

      expect(user.anonymize(NOW).isLeft()).toBe(true);
    });
  });

  it("erases the personal data when anonymized", () => {
    const user = makeUser({
      ...MFA_ENABLED,
      ...STATES.PENDING_DELETION,
      avatarKey: "avatars/key.png",
    });

    user.anonymize(NOW);

    expect(user).toMatchObject({
      anonymizedAt: NOW,
      avatarKey: null,
      mfaTotpEnabledAt: null,
      mfaTotpSecretEncrypted: null,
      passwordHash: null,
    });
    expect(user.name.value).toBe("Deleted User");
    expect(user.email.value).toBe(
      `deleted+${user.id.toValue()}@deleted.invalid`
    );
  });
});
