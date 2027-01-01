import { Controller, Get, Res } from "@nestjs/common";
import { ApiOkResponse, ApiServiceUnavailableResponse } from "@nestjs/swagger";
import type { FastifyReply } from "fastify";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { Public } from "@/shared/infra/auth/public.decorator";
import { SkipRateLimit } from "@/shared/infra/http/rate-limit/rate-limit.decorator";
import { ReadinessService } from "./readiness.service";

export interface LiveResponse {
  status: "ok";
}

const readyResponseSchema = z.object({
  checks: z
    .record(z.string(), z.enum(["up", "down"]))
    .describe('State of each dependency, e.g. `{ postgres: "up" }`'),
  status: z.enum(["ok", "error"]),
});

export type ReadyResponse = z.infer<typeof readyResponseSchema>;

class ReadyResponseDto extends createZodDto(readyResponseSchema) {}

const SERVICE_UNAVAILABLE = 503;

/** Probes need no login nor rate limit: an orchestrator polls them constantly. */
@Public()
@SkipRateLimit()
@Controller("health")
export class HealthController {
  constructor(
    private readonly readiness: ReadinessService,
    private readonly logContext: LogContextPort
  ) {}

  /** Liveness: the process answers. Never touches a dependency. */
  @Get("live")
  live(): LiveResponse {
    return { status: "ok" };
  }

  /**
   * Readiness: `200` only when every `HealthIndicator` is `up`, else `503`
   * with the same shape. A probe result for orchestrators, not an API error:
   * it is not Problem Details (ADR-0033). The failure reasons go only to the
   * canonical log line, never to the body (they may name a host).
   */
  @Get("ready")
  @ApiOkResponse({
    description: "Every dependency is up",
    type: ReadyResponseDto,
  })
  @ApiServiceUnavailableResponse({
    description: "At least one dependency is down",
    type: ReadyResponseDto,
  })
  async ready(
    @Res({ passthrough: true }) reply: FastifyReply
  ): Promise<ReadyResponse> {
    const report = await this.readiness.check();
    this.logContext.set({
      healthCheckFailures: report.failures,
      healthChecks: report.checks,
    });
    if (report.status === "error") {
      reply.status(SERVICE_UNAVAILABLE);
    }
    return { checks: { ...report.checks }, status: report.status };
  }
}
