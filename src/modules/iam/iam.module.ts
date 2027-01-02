import { Module } from "@nestjs/common";
import { UsersRepository } from "./application/repositories/users.repository";
import { PrismaUsersRepository } from "./infra/persistence/prisma/repositories/prisma-users.repository";

/**
 * The whole `iam` context but its HTTP side, which is what the worker loads
 * (ADR-0041). Controllers belong to `IamHttpModule`.
 */
@Module({
  providers: [{ provide: UsersRepository, useClass: PrismaUsersRepository }],
})
export class IamModule {}
