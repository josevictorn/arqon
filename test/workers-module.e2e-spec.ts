import { Injectable, Module, type OnModuleDestroy } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { WorkersModule } from "@/shared/infra/messaging/workers.module";
import { createTestApp } from "@/test/support/create-test-app";

const closed: string[] = [];

/** Stands for the delivery worker: slow to stop, and still using the stores. */
@Injectable()
class ProbeWorker implements OnModuleDestroy {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mongo: MongoReadService,
    private readonly redis: RedisService
  ) {}

  async onModuleDestroy(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 50));
    await this.prisma.rootClient.$queryRaw`SELECT 1`;
    await this.mongo.db().command({ ping: 1 });
    await this.redis.client.ping();
    closed.push("worker");
  }
}

@Module({ providers: [ProbeWorker] })
class ProbeWorkersModule {}

describe("WorkersModule in the API process (T4.03a)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is not loaded with RUN_WORKERS_IN_API=false", async () => {
    vi.stubEnv("RUN_WORKERS_IN_API", "false");
    const { app, close } = await createTestApp();

    expect(() => app.select(WorkersModule)).toThrow();
    await close();
  });

  it("is loaded with RUN_WORKERS_IN_API=true", async () => {
    vi.stubEnv("RUN_WORKERS_IN_API", "true");
    const { app, close } = await createTestApp();

    expect(app.select(WorkersModule).get(WorkersModule)).toBeInstanceOf(
      WorkersModule
    );
    await close();
  });

  it("stops the workers before any store closes", async () => {
    vi.stubEnv("RUN_WORKERS_IN_API", "true");
    const { app, close } = await createTestApp({
      configure: (builder) => {
        builder.overrideModule(WorkersModule).useModule(ProbeWorkersModule);
      },
    });
    const { rootClient } = app.get(PrismaService);
    const disconnect = rootClient.$disconnect.bind(rootClient);
    vi.spyOn(rootClient, "$disconnect").mockImplementation(async () => {
      closed.push("postgres");
      await disconnect();
    });

    await close();

    expect(closed).toEqual(["worker", "postgres"]);
  });
});
