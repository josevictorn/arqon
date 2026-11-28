import { AsyncLocalStorage } from "node:async_hooks";
import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { EnvService } from "@/shared/infra/config/env.service";
import { createPrismaPgAdapter } from "./create-prisma-pg-adapter";
import { type Prisma, PrismaClient } from "./generated/client";

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly root: PrismaClient;
  private readonly transactions =
    new AsyncLocalStorage<Prisma.TransactionClient>();

  constructor(env: EnvService) {
    this.root = new PrismaClient({
      adapter: createPrismaPgAdapter(env.get("DATABASE_URL")),
    });
  }

  /**
   * What repositories use: the `tx` of the active `uow.execute` or, outside
   * one, the root client (ADR-0009, A1). Never receive the `tx` as a parameter.
   */
  get client(): Prisma.TransactionClient {
    return this.transactions.getStore() ?? this.root;
  }

  /**
   * The root client, outside any transaction. Only for the `UnitOfWork`
   * (`$transaction`) and infra that must not join it (health checks).
   */
  get rootClient(): PrismaClient {
    return this.root;
  }

  /** Makes `client` return `tx` while `fn` runs. Only the `UnitOfWork` calls it. */
  runInTransaction<T>(tx: Prisma.TransactionClient, fn: () => T): T {
    return this.transactions.run(tx, fn);
  }

  async onModuleInit(): Promise<void> {
    await this.root.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.root.$disconnect();
  }
}
