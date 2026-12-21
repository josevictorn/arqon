import { Injectable } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { FastifyReply } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import type { LogAttributes } from "@/shared/application/logging/logger.port";
import { HealthController } from "./health.controller";
import type { ReadinessReport, ReadinessService } from "./readiness.service";

@Injectable()
class Dependency {
  value(): string {
    return "injected";
  }
}

@Injectable()
class Consumer {
  constructor(private readonly dependency: Dependency) {}

  read(): string {
    return this.dependency.value();
  }
}

class RecordingLogContext extends LogContextPort {
  readonly attributes: LogAttributes[] = [];

  set(attributes: LogAttributes): void {
    this.attributes.push(attributes);
  }
}

const controllerWith = (report: ReadinessReport) => {
  const check = vi.fn(async () => report);
  const logContext = new RecordingLogContext();
  const readiness: Pick<ReadinessService, "check"> = { check };
  const controller = new HealthController(
    readiness as ReadinessService,
    logContext
  );
  return { check, controller, logContext };
};

const replyStub = () => {
  const status = vi.fn();
  return { reply: { status } as unknown as FastifyReply, status };
};

describe("HealthController", () => {
  it("reports liveness without checking any dependency", () => {
    const { check, controller } = controllerWith({
      checks: {},
      failures: {},
      status: "ok",
    });

    expect(controller.live()).toEqual({ status: "ok" });
    expect(check).not.toHaveBeenCalled();
  });

  it("answers ready with 200 when every check is up", async () => {
    const { controller, logContext } = controllerWith({
      checks: { postgres: "up", redis: "up" },
      failures: {},
      status: "ok",
    });
    const { reply, status } = replyStub();

    await expect(controller.ready(reply)).resolves.toEqual({
      checks: { postgres: "up", redis: "up" },
      status: "ok",
    });
    expect(status).not.toHaveBeenCalled();
    expect(logContext.attributes).toEqual([
      {
        healthCheckFailures: {},
        healthChecks: { postgres: "up", redis: "up" },
      },
    ]);
  });

  it("answers 503 with only up/down in the body and the reasons in the log context", async () => {
    const { controller, logContext } = controllerWith({
      checks: { postgres: "up", redis: "down" },
      failures: { redis: "timeout" },
      status: "error",
    });
    const { reply, status } = replyStub();

    const body = await controller.ready(reply);

    expect(status).toHaveBeenCalledWith(503);
    expect(body).toEqual({
      checks: { postgres: "up", redis: "down" },
      status: "error",
    });
    expect(JSON.stringify(body)).not.toContain("timeout");
    expect(logContext.attributes).toEqual([
      {
        healthCheckFailures: { redis: "timeout" },
        healthChecks: { postgres: "up", redis: "down" },
      },
    ]);
  });
});

describe("SWC decorator metadata", () => {
  it("injects a provider via constructor", async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [Dependency, Consumer],
    }).compile();

    expect(moduleRef.get(Consumer).read()).toBe("injected");
  });
});
