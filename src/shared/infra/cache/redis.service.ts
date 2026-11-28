import {
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import { Redis } from "ioredis";
import { EnvService } from "@/shared/infra/config/env.service";

/**
 * The only door to Redis/Valkey (T3.07): one `ioredis` client per process,
 * bound to the Nest lifecycle. Every key is namespaced by `keyPrefix` =
 * `${REDIS_KEY_NAMESPACE}${APP_SLUG}:` (ADR-0012), applied by `ioredis` to
 * key arguments, but **not** to `SCAN MATCH` patterns nor to the keys `SCAN`
 * returns: those handle the prefix by hand.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnApplicationShutdown {
  readonly client: Redis;
  readonly keyPrefix: string;

  constructor(env: EnvService) {
    this.keyPrefix = `${env.get("REDIS_KEY_NAMESPACE")}${env.get("APP_SLUG")}:`;
    this.client = new Redis(env.get("REDIS_URL"), {
      keyPrefix: this.keyPrefix,
      lazyConnect: true,
    });
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.client.status === "ready") {
      await this.client.quit();
      return;
    }
    this.client.disconnect();
  }
}
