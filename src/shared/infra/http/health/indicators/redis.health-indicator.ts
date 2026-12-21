import { Injectable } from "@nestjs/common";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { HealthIndicator } from "../health-indicator";

/** `PING` on the app's Redis client. */
@Injectable()
export class RedisHealthIndicator extends HealthIndicator {
  readonly name = "redis";

  constructor(private readonly redis: RedisService) {
    super();
  }

  async check(): Promise<void> {
    await this.redis.client.ping();
  }
}
