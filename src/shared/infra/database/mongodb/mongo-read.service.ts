import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import { type Collection, type Db, type Document, MongoClient } from "mongodb";
import { EnvService } from "@/shared/infra/config/env.service";

/**
 * The read side's only door to MongoDB: one `MongoClient` per process, bound
 * to the Nest lifecycle. Views are always reached through `collection<T>()`.
 */
@Injectable()
export class MongoReadService implements OnModuleInit, OnApplicationShutdown {
  private readonly client: MongoClient;

  constructor(env: EnvService) {
    this.client = new MongoClient(env.get("MONGODB_URI"));
  }

  /** The database named in `MONGODB_URI`. */
  db(): Db {
    return this.client.db();
  }

  /** Typed view collection, e.g. `collection<BillingOverviewReadModel>(…)`. */
  collection<T extends Document>(name: string): Collection<T> {
    return this.db().collection<T>(name);
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}
