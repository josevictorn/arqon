import { Injectable } from "@nestjs/common";
import { OrganizationRateLimitPolicy } from "@/shared/application/rate-limit/organization-rate-limit.policy";
import { EnvService } from "@/shared/infra/config/env.service";

/** Same limit for every organization: `RATE_LIMIT_ORG_DEFAULT_RPM` (until T7.07). */
@Injectable()
export class EnvOrganizationRateLimitPolicy extends OrganizationRateLimitPolicy {
  private readonly rpm: number;

  constructor(env: EnvService) {
    super();
    this.rpm = env.get("RATE_LIMIT_ORG_DEFAULT_RPM");
  }

  getRpm(_organizationId: string): Promise<number> {
    return Promise.resolve(this.rpm);
  }
}
