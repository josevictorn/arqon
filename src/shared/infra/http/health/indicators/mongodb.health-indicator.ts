import { Injectable } from "@nestjs/common";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { HealthIndicator } from "../health-indicator";

/** `ping` on the read side database. */
@Injectable()
export class MongoDbHealthIndicator extends HealthIndicator {
  readonly name = "mongodb";

  constructor(private readonly mongo: MongoReadService) {
    super();
  }

  async check(): Promise<void> {
    await this.mongo.db().command({ ping: 1 });
  }
}
