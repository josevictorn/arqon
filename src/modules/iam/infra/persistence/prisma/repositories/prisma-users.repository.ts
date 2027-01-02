import { Injectable } from "@nestjs/common";
import type { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { type Either, left, right } from "@/shared/core/logic/either";
import { OptimisticLockException } from "@/shared/infra/database/optimistic-lock.exception";
import { Prisma } from "@/shared/infra/database/prisma/generated/client";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { UsersRepository } from "../../../../application/repositories/users.repository";
import type { User } from "../../../../domain/entities/user";
import { EmailAlreadyInUseError } from "../../../../domain/errors/user.errors";
import { toUser, toUserRow } from "../mappers/prisma-user.mapper";

const UNIQUE_VIOLATION = "P2002";
const EMAIL_INDEX = "users_email_key";

/** Where the `pg` driver adapter reports the violated index. */
interface UniqueViolationMeta {
  readonly driverAdapterError?: {
    readonly cause?: { readonly constraint?: { readonly index?: string } };
  };
}

const isEmailTaken = (error: unknown): boolean => {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== UNIQUE_VIOLATION
  ) {
    return false;
  }
  const meta = error.meta as UniqueViolationMeta | undefined;
  return meta?.driverAdapterError?.cause?.constraint?.index === EMAIL_INDEX;
};

@Injectable()
export class PrismaUsersRepository extends UsersRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findById(id: UniqueEntityID): Promise<User | null> {
    const row = await this.prisma.client.user.findUnique({
      where: { id: id.toString() },
    });
    return row === null ? null : toUser(row);
  }

  async create(user: User): Promise<Either<EmailAlreadyInUseError, void>> {
    try {
      await this.prisma.client.user.create({
        data: { ...toUserRow(user), version: 1 },
      });
      return right(undefined);
    } catch (error) {
      if (isEmailTaken(error)) {
        return left(new EmailAlreadyInUseError());
      }
      throw error;
    }
  }

  async save(user: User): Promise<void> {
    const { id, ...data } = toUserRow(user);
    const { count } = await this.prisma.client.user.updateMany({
      data: { ...data, version: { increment: 1 } },
      where: { id, version: user.version },
    });
    if (count === 0) {
      throw new OptimisticLockException("User", id, user.version);
    }
  }
}
