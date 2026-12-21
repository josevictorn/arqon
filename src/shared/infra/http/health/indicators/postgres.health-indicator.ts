import { Injectable } from "@nestjs/common";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { HealthIndicator } from "../health-indicator";

/** `SELECT 1` on the root client: never inside an active `UnitOfWork`. */
@Injectable()
export class PostgresHealthIndicator extends HealthIndicator {
  readonly name = "postgres";

  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async check(): Promise<void> {
    await this.prisma.rootClient.$queryRaw`SELECT 1`;
  }
}
