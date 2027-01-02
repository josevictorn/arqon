import { beforeEach, describe, expect, it } from "vitest";
import type { UsersRepository } from "@/modules/iam/application/repositories/users.repository";
import type {
  User,
  UserProps,
  UserStatus,
} from "@/modules/iam/domain/entities/user";
import { EmailAlreadyInUseError } from "@/modules/iam/domain/errors/user.errors";
import { Email } from "@/modules/iam/domain/value-objects/email";
import { SupportedLocale } from "@/modules/iam/domain/value-objects/supported-locale";
import { UserName } from "@/modules/iam/domain/value-objects/user-name";
import { OptimisticLockException } from "@/shared/infra/database/optimistic-lock.exception";
import { fakeEntityId } from "@/test/factories/fake-ids";
import { makeUser } from "@/test/factories/user.factory";

const at = (day: number) => new Date(Date.UTC(2026, 2, day, 10, 20, 30, 456));

/** Every value differs, so that two swapped columns do not go unnoticed. */
const PENDING_DELETION: UserProps = {
  anonymizedAt: null,
  avatarKey: "avatars/user.webp",
  createdAt: at(1),
  deletionRequestedAt: at(4),
  deletionScheduledFor: at(19),
  email: Email.restore("ana@example.com"),
  emailVerifiedAt: at(2),
  locale: SupportedLocale.restore("en"),
  mfaTotpEnabledAt: at(3),
  mfaTotpSecretEncrypted: "encrypted-secret",
  name: UserName.restore("Ana Conceição"),
  passwordHash: "password-hash",
  updatedAt: at(5),
};

const ACTIVE: UserProps = {
  ...PENDING_DELETION,
  deletionRequestedAt: null,
  deletionScheduledFor: null,
};

const STATES: Record<UserStatus, UserProps> = {
  ACTIVE,
  ANONYMIZED: {
    ...PENDING_DELETION,
    anonymizedAt: at(20),
    avatarKey: null,
    mfaTotpEnabledAt: null,
    mfaTotpSecretEncrypted: null,
    passwordHash: null,
  },
  PENDING_DELETION,
  UNVERIFIED: {
    ...ACTIVE,
    avatarKey: null,
    emailVerifiedAt: null,
    mfaTotpEnabledAt: null,
    mfaTotpSecretEncrypted: null,
  },
};
const STATUSES = Object.keys(STATES) as UserStatus[];

/**
 * Same behavior for the in-memory repository and the Prisma one.
 * `createRepository` returns an empty repository.
 */
export const describeUsersRepositoryContract = (
  name: string,
  createRepository: () => Promise<UsersRepository> | UsersRepository
): void => {
  describe(`${name} (UsersRepository contract)`, () => {
    let users: UsersRepository;

    beforeEach(async () => {
      users = await createRepository();
    });

    /** Stores a user and returns it as read back. */
    const givenUser = async (props: Partial<UserProps> = {}): Promise<User> => {
      const user = makeUser({ ...props, version: 0 });
      expect((await users.create(user)).isRight()).toBe(true);
      const stored = await users.findById(user.id);
      if (stored === null) {
        throw new Error("The user was not stored.");
      }
      return stored;
    };

    it.each(STATUSES)("creates and reads back an %s user", async (status) => {
      const id = fakeEntityId();
      const user = makeUser({ ...STATES[status], id, version: 0 });

      const result = await users.create(user);

      expect(result.isRight()).toBe(true);
      const found = await users.findById(id);
      expect(found?.status).toBe(status);
      expect(found).toStrictEqual(
        makeUser({ ...STATES[status], id, version: 1 })
      );
    });

    it.each(STATUSES)("saves and reads back an %s user", async (status) => {
      const { id } = await givenUser({ createdAt: at(1) });

      await users.save(makeUser({ ...STATES[status], id, version: 1 }));

      expect(await users.findById(id)).toStrictEqual(
        makeUser({ ...STATES[status], id, version: 2 })
      );
    });

    it("returns null for an unknown id", async () => {
      await givenUser();

      expect(await users.findById(fakeEntityId())).toBeNull();
    });

    it("persists a change only through save", async () => {
      const user = await givenUser();
      user.changePassword("new-hash", at(6));

      expect((await users.findById(user.id))?.passwordHash).not.toBe(
        "new-hash"
      );
      await users.save(user);
      expect((await users.findById(user.id))?.passwordHash).toBe("new-hash");
    });

    it("refuses an e-mail already in use and keeps the first user", async () => {
      const first = await givenUser({ email: ACTIVE.email });
      const second = makeUser({ email: ACTIVE.email, version: 0 });

      const result = await users.create(second);

      expect(result.value).toBeInstanceOf(EmailAlreadyInUseError);
      expect(await users.findById(second.id)).toBeNull();
      expect(await users.findById(first.id)).toStrictEqual(first);
    });

    it("rejects a repeated id as an error, not as an e-mail in use", async () => {
      const { id } = await givenUser();

      await expect(
        users.create(makeUser({ id, version: 0 }))
      ).rejects.toThrow();
    });

    it("refuses to save an old version and keeps the newer data", async () => {
      const stale = await givenUser();
      const fresh = await users.findById(stale.id);
      fresh?.changePassword("newer-hash", at(6));
      await users.save(fresh as User);
      stale.changePassword("stale-hash", at(7));

      await expect(users.save(stale)).rejects.toBeInstanceOf(
        OptimisticLockException
      );
      const found = await users.findById(stale.id);
      expect(found?.passwordHash).toBe("newer-hash");
      expect(found?.version).toBe(2);
    });

    it("refuses to save a user that was never created", async () => {
      const user = makeUser({ version: 0 });

      await expect(users.save(user)).rejects.toBeInstanceOf(
        OptimisticLockException
      );
      expect(await users.findById(user.id)).toBeNull();
    });
  });
};
