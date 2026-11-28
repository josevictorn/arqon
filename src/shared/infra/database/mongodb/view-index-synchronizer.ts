import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { type Document, MongoServerError } from "mongodb";
import { EnvService } from "@/shared/infra/config/env.service";
import { indexSpecDivergences } from "./index-spec";
import { MongoReadService } from "./mongo-read.service";
import type { ViewDefinition } from "./view-definition";
import { ViewRegistry } from "./view-registry";

/** `listIndexes` on a collection that does not exist yet. */
const NAMESPACE_NOT_FOUND = 26;

/**
 * Boot error: an index with the declared name exists with another
 * specification. Changing an index means a new name (and dropping the old one
 * by hand); the synchronizer never drops or rebuilds indexes.
 */
export class ViewIndexMismatchError extends Error {
  readonly collection: string;
  readonly indexName: string;

  constructor(collection: string, indexName: string, fields: string[]) {
    super(
      `MongoDB index "${indexName}" on "${collection}" differs from its ViewDefinition (${fields.join(", ")}). Give the new specification a new name and drop the old index.`
    );
    this.name = "ViewIndexMismatchError";
    this.collection = collection;
    this.indexName = indexName;
  }
}

/**
 * Creates the missing indexes of every registered view on boot and fails fast
 * when an existing one diverges. Undeclared indexes are left untouched.
 * Disabled by `MONGO_SYNC_INDEXES_ON_BOOT=false`.
 */
@Injectable()
export class ViewIndexSynchronizer implements OnApplicationBootstrap {
  constructor(
    private readonly mongo: MongoReadService,
    private readonly registry: ViewRegistry,
    private readonly env: EnvService
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (this.env.get("MONGO_SYNC_INDEXES_ON_BOOT")) {
      await this.synchronize();
    }
  }

  async synchronize(): Promise<void> {
    await Promise.all(
      this.registry.views().map((view) => this.synchronizeView(view))
    );
  }

  private async synchronizeView(view: ViewDefinition): Promise<void> {
    const existing = new Map(
      (await this.existingIndexes(view.collection)).map((index) => [
        index.name,
        index,
      ])
    );

    const missing = view.indexes.filter((declared) => {
      const current = existing.get(declared.name);
      if (!current) {
        return true;
      }
      const divergences = indexSpecDivergences(declared, current);
      if (divergences.length > 0) {
        throw new ViewIndexMismatchError(
          view.collection,
          declared.name,
          divergences
        );
      }
      return false;
    });

    if (missing.length > 0) {
      await this.mongo.collection(view.collection).createIndexes([...missing]);
    }
  }

  private async existingIndexes(collection: string): Promise<Document[]> {
    try {
      return await this.mongo.collection(collection).listIndexes().toArray();
    } catch (error) {
      if (
        error instanceof MongoServerError &&
        error.code === NAMESPACE_NOT_FOUND
      ) {
        return [];
      }
      throw error;
    }
  }
}
