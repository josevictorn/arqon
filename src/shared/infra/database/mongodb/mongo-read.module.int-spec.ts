import { Test, type TestingModule } from "@nestjs/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { EnvModule } from "@/shared/infra/config/env.module";
import {
  createTestMongoDatabase,
  dropTestMongoDatabase,
  getTestMongoDatabase,
  withMongoClient,
} from "@/test/support/mongo";
import { MongoReadModule } from "./mongo-read.module";
import { MongoReadService } from "./mongo-read.service";
import type { ViewDefinition } from "./view-definition";
import { ViewIndexMismatchError } from "./view-index-synchronizer";

const TEST_DATABASE_NAME = /^test_\d+_[0-9a-f]{32}$/u;
const MISMATCH_MESSAGE = /"tenant_slug_unique" on "changed_views".*\(key\)/u;
const TTL_SECONDS = 3600;

interface CounterView {
  _id: string;
  counter: number;
  expiresAt: Date;
  slug: string;
  tenantId: string;
}

const counterViews = (collection: string): ViewDefinition => ({
  collection,
  indexes: [
    { key: { slug: 1, tenantId: 1 }, name: "tenant_slug_unique", unique: true },
    {
      expireAfterSeconds: TTL_SECONDS,
      key: { expiresAt: 1 },
      name: "expires_at_ttl",
    },
  ],
});

/** Indexes as the server reports them, read with a separate client. */
const listIndexes = (collection: string) =>
  withMongoClient(async (client) => {
    const names = await client
      .db(getTestMongoDatabase().name)
      .listCollections({ name: collection }, { nameOnly: true })
      .toArray();
    return names.length === 0
      ? []
      : client
          .db(getTestMongoDatabase().name)
          .collection(collection)
          .listIndexes()
          .toArray();
  });

describe("MongoReadModule (int)", () => {
  const opened: TestingModule[] = [];

  /** Compiles a module with `views` registered; `init()` is up to the test. */
  const compile = async (...views: ViewDefinition[]) => {
    const moduleRef = await Test.createTestingModule({
      imports: [EnvModule, MongoReadModule, MongoReadModule.forFeature(views)],
    }).compile();
    opened.push(moduleRef);
    return moduleRef;
  };

  const boot = async (...views: ViewDefinition[]) => {
    const moduleRef = await compile(...views);
    await moduleRef.init();
    return moduleRef;
  };

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(opened.splice(0).map((moduleRef) => moduleRef.close()));
  });

  describe("index synchronization", () => {
    it("creates the declared compound unique and TTL indexes on boot", async () => {
      await boot(counterViews("created_views"));

      const indexes = await listIndexes("created_views");

      expect(indexes).toHaveLength(3);
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: { _id: 1 }, name: "_id_" }),
          expect.objectContaining({
            key: { slug: 1, tenantId: 1 },
            name: "tenant_slug_unique",
            unique: true,
          }),
          expect.objectContaining({
            expireAfterSeconds: TTL_SECONDS,
            key: { expiresAt: 1 },
            name: "expires_at_ttl",
          }),
        ])
      );
    });

    it("is idempotent: booting again neither fails nor duplicates indexes", async () => {
      const view = counterViews("idempotent_views");
      await boot(view);
      const first = await listIndexes("idempotent_views");

      await boot(view);

      expect(await listIndexes("idempotent_views")).toEqual(first);
    });

    it("fails the boot when an index changes its key under the same name", async () => {
      const original = counterViews("changed_views");
      await boot(original);
      const changed: ViewDefinition = {
        ...original,
        indexes: original.indexes.map((index) =>
          index.name === "tenant_slug_unique"
            ? { ...index, key: { tenantId: 1 } }
            : index
        ),
      };

      // Not in `opened`: `close()` re-awaits the failed init and rethrows,
      // so the connection is closed by hand.
      const moduleRef = await Test.createTestingModule({
        imports: [
          EnvModule,
          MongoReadModule,
          MongoReadModule.forFeature([changed]),
        ],
      }).compile();
      const booting = moduleRef.init();

      try {
        await expect(booting).rejects.toThrow(ViewIndexMismatchError);
        await expect(booting).rejects.toThrow(MISMATCH_MESSAGE);
      } finally {
        await moduleRef.get(MongoReadService).onApplicationShutdown();
      }
    });

    it("leaves undeclared indexes in place", async () => {
      await boot(counterViews("extra_views"));

      await boot({ collection: "extra_views", indexes: [] });

      expect(await listIndexes("extra_views")).toHaveLength(3);
    });

    it("creates no index with MONGO_SYNC_INDEXES_ON_BOOT=false", async () => {
      vi.stubEnv("MONGO_SYNC_INDEXES_ON_BOOT", "false");

      await boot(counterViews("disabled_views"));

      expect(await listIndexes("disabled_views")).toEqual([]);
    });

    it("registers the views of every forFeature call", async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          EnvModule,
          MongoReadModule,
          MongoReadModule.forFeature([counterViews("feature_a_views")]),
          MongoReadModule.forFeature([counterViews("feature_b_views")]),
        ],
      }).compile();
      opened.push(moduleRef);
      await moduleRef.init();

      expect(await listIndexes("feature_a_views")).toHaveLength(3);
      expect(await listIndexes("feature_b_views")).toHaveLength(3);
    });
  });

  describe("MongoReadService", () => {
    it("updates a typed view with atomic operators, no cast", async () => {
      const moduleRef = await boot(counterViews("typed_views"));
      const views = moduleRef
        .get(MongoReadService)
        .collection<CounterView>("typed_views");
      const id = UniqueEntityID.create().toString();
      const increment = () =>
        views.updateOne(
          { _id: id },
          {
            $inc: { counter: 1 },
            $setOnInsert: {
              expiresAt: new Date(Date.now() + TTL_SECONDS * 1000),
              slug: "acme",
              tenantId: UniqueEntityID.create().toString(),
            },
          },
          { upsert: true }
        );

      await increment();
      await increment();

      await expect(views.findOne({ _id: id })).resolves.toMatchObject({
        _id: id,
        counter: 2,
        slug: "acme",
      });
    });

    it("closes the connection on shutdown", async () => {
      const moduleRef = await boot();
      const { client } = moduleRef.get(MongoReadService).db();
      const closed = vi.fn();
      client.once("topologyClosed", closed);

      await moduleRef.close();

      expect(closed).toHaveBeenCalledOnce();
    });
  });

  describe("test database isolation", () => {
    it("runs inside the isolated database of this test file", async () => {
      const moduleRef = await boot();

      const { databaseName } = moduleRef.get(MongoReadService).db();

      expect(databaseName).toBe(getTestMongoDatabase().name);
      expect(databaseName).toMatch(TEST_DATABASE_NAME);
    });

    it("gives another file another database and drops it on teardown", async () => {
      const other = createTestMongoDatabase();
      const exists = () =>
        withMongoClient(async (client) => {
          const { databases } = await client
            .db()
            .admin()
            .listDatabases({ nameOnly: true });
          return databases.some(({ name }) => name === other.name);
        });
      await withMongoClient((client) =>
        client.db(other.name).collection("probe").insertOne({ ok: true })
      );

      expect(other.name).not.toBe(getTestMongoDatabase().name);
      expect(other.name).toMatch(TEST_DATABASE_NAME);
      await expect(exists()).resolves.toBe(true);

      await dropTestMongoDatabase(other.name);

      await expect(exists()).resolves.toBe(false);
    });
  });
});
