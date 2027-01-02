import { Global, Module } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { UsersRepository } from "@/modules/iam/application/repositories/users.repository";
import { EmailAlreadyInUseError } from "@/modules/iam/domain/errors/user.errors";
import { Email } from "@/modules/iam/domain/value-objects/email";
import { IamModule } from "@/modules/iam/iam.module";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { UnitOfWork } from "@/shared/application/unit-of-work";
import { ConcurrencyError } from "@/shared/core/errors/common-errors";
import { right } from "@/shared/core/logic/either";
import { EnvModule } from "@/shared/infra/config/env.module";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { RequestContextModule } from "@/shared/infra/context/request-context.module";
import { PrismaModule } from "@/shared/infra/database/prisma/prisma.module";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { UnitOfWorkModule } from "@/shared/infra/database/unit-of-work.module";
import { describeUsersRepositoryContract } from "@/test/contracts/users-repository.contract";
import { makeUser } from "@/test/factories/user.factory";
import { fakeSubscriptions } from "@/test/fakes/fake-subscriptions";
import { deferred } from "@/test/support/deferred";

/** Stands in for the `MessagingModule`: no consumers. */
@Global()
@Module({
  exports: [IntegrationEventSubscriptions],
  providers: [
    { provide: IntegrationEventSubscriptions, useValue: fakeSubscriptions() },
  ],
})
class NoSubscriptionsModule {}

describe("PrismaUsersRepository (int)", () => {
  let moduleRef: TestingModule;
  let context: AlsRequestContext;
  let prisma: PrismaService;
  let uow: UnitOfWork;
  let users: UsersRepository;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        EnvModule,
        RequestContextModule,
        NoSubscriptionsModule,
        PrismaModule,
        UnitOfWorkModule,
        IamModule,
      ],
    }).compile();
    await moduleRef.init();
    context = moduleRef.get(AlsRequestContext);
    prisma = moduleRef.get(PrismaService);
    uow = moduleRef.get(UnitOfWork);
    users = moduleRef.get(UsersRepository, { strict: false });
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  describeUsersRepositoryContract("PrismaUsersRepository", async () => {
    await prisma.client.user.deleteMany();
    return users;
  });

  it("turns a save at an old version into a ConcurrencyError", async () => {
    const user = makeUser({ version: 0 });
    await users.create(user);
    const stale = await users.findById(user.id);
    const fresh = await users.findById(user.id);
    if (stale === null || fresh === null) {
      throw new Error("The user was not stored.");
    }
    const now = new Date("2026-03-01T10:20:30.456Z");
    fresh.changePassword("newer-hash", now);
    stale.changePassword("stale-hash", now);

    const save = (changed: typeof user) =>
      context.runAsSystem(() =>
        uow.execute<never, void>(async () => {
          await users.save(changed);
          uow.track(changed);
          return right(undefined);
        })
      );

    expect((await save(fresh)).isRight()).toBe(true);
    expect((await save(stale)).value).toBeInstanceOf(ConcurrencyError);
    expect((await users.findById(user.id))?.passwordHash).toBe("newer-hash");
  });

  it("stores only one of two simultaneous sign-ups with the same e-mail", async () => {
    const email = Email.restore("same@example.com");
    const bothOpen = deferred<void>();
    let open = 0;

    const signUp = () =>
      context.runAsSystem(() =>
        uow.execute<EmailAlreadyInUseError, void>(async () => {
          const user = makeUser({ email, version: 0 });
          // Neither inserts before both transactions are open.
          open += 1;
          if (open === 2) {
            bothOpen.resolve();
          }
          await bothOpen.promise;
          uow.track(user);
          return users.create(user);
        })
      );

    const results = await Promise.all([signUp(), signUp()]);

    const refused = results.filter((result) => result.isLeft());
    expect(refused).toHaveLength(1);
    expect(refused[0]?.value).toBeInstanceOf(EmailAlreadyInUseError);
    expect(refused[0]?.value).toMatchObject({
      code: "IAM.EMAIL_ALREADY_IN_USE",
    });
    expect(
      await prisma.client.user.count({ where: { email: email.value } })
    ).toBe(1);
  });
});
