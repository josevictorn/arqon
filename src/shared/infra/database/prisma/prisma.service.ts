import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { EnvService } from "@/shared/infra/config/env.service";
import { createPrismaPgAdapter } from "./create-prisma-pg-adapter";
import { PrismaClient } from "./generated/client";

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly root: PrismaClient;

  constructor(env: EnvService) {
    this.root = new PrismaClient({
      adapter: createPrismaPgAdapter(env.get("DATABASE_URL")),
    });
  }

  get client(): PrismaClient {
    return this.root;
  }

  async onModuleInit(): Promise<void> {
    await this.root.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.root.$disconnect();
  }
}
