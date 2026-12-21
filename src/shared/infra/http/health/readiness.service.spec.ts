import { DiscoveryModule } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EnvService } from "@/shared/infra/config/env.service";
import { HealthIndicator } from "./health-indicator";
import {
  DuplicateHealthIndicatorError,
  ReadinessService,
} from "./readiness.service";

const TIMEOUT_MS = 50;

class StubIndicator extends HealthIndicator {
  constructor(
    readonly name: string,
    private readonly behavior: () => Promise<void>
  ) {
    super();
  }

  check(): Promise<void> {
    return this.behavior();
  }
}

class DriverError extends Error {
  constructor() {
    super("connect ECONNREFUSED db.internal:5432 user=admin");
    this.name = "DriverError";
  }
}

const envStub = (): EnvService => {
  const get = vi.fn((key: string) => {
    if (key !== "HEALTH_CHECK_TIMEOUT_MS") {
      throw new Error(`unexpected env ${key}`);
    }
    return TIMEOUT_MS;
  });
  return { get } as unknown as EnvService;
};

const bootWith = async (...indicators: HealthIndicator[]) => {
  const moduleRef = await Test.createTestingModule({
    imports: [DiscoveryModule],
    providers: [
      ReadinessService,
      { provide: EnvService, useValue: envStub() },
      ...indicators.map((indicator, index) => ({
        provide: `indicator-${index}`,
        useValue: indicator,
      })),
      { provide: "not-an-indicator", useValue: { name: "nope" } },
    ],
  }).compile();
  await moduleRef.init();
  return moduleRef;
};

const never = (): Promise<void> => new Promise<void>(() => undefined);

describe("ReadinessService", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is ok with no indicator registered", async () => {
    const moduleRef = await bootWith();

    await expect(moduleRef.get(ReadinessService).check()).resolves.toEqual({
      checks: {},
      failures: {},
      status: "ok",
    });
  });

  it("reports every discovered indicator up, sorted by name", async () => {
    const moduleRef = await bootWith(
      new StubIndicator("redis", async () => undefined),
      new StubIndicator("postgres", async () => undefined)
    );

    const report = await moduleRef.get(ReadinessService).check();

    expect(report).toEqual({
      checks: { postgres: "up", redis: "up" },
      failures: {},
      status: "ok",
    });
    expect(Object.keys(report.checks)).toEqual(["postgres", "redis"]);
  });

  it("marks failed and timed out checks down, with the reason but never the message", async () => {
    const moduleRef = await bootWith(
      new StubIndicator("postgres", () => Promise.reject(new DriverError())),
      new StubIndicator("mongodb", never),
      new StubIndicator("redis", async () => undefined),
      new StubIndicator("kafka", () => Promise.reject("boom"))
    );

    const report = await moduleRef.get(ReadinessService).check();

    expect(report).toEqual({
      checks: {
        kafka: "down",
        mongodb: "down",
        postgres: "down",
        redis: "up",
      },
      failures: {
        kafka: "unknown",
        mongodb: "timeout",
        postgres: "DriverError",
      },
      status: "error",
    });
    expect(JSON.stringify(report)).not.toContain("ECONNREFUSED");
  });

  it("runs the checks in parallel: two hung checks cost one timeout", async () => {
    vi.useFakeTimers();
    const moduleRef = await bootWith(
      new StubIndicator("a", never),
      new StubIndicator("b", never)
    );
    let settled = false;
    const report = moduleRef
      .get(ReadinessService)
      .check()
      .then((result) => {
        settled = true;
        return result;
      });

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    expect(settled).toBe(true);
    await expect(report).resolves.toMatchObject({ status: "error" });
  });

  it("refuses two indicators with the same name at boot", async () => {
    await expect(
      bootWith(
        new StubIndicator("redis", async () => undefined),
        new StubIndicator("redis", async () => undefined)
      )
    ).rejects.toBeInstanceOf(DuplicateHealthIndicatorError);
  });

  it("counts an indicator provided under two tokens once", async () => {
    const shared = new StubIndicator("redis", async () => undefined);
    const moduleRef = await bootWith(shared, shared);

    await expect(moduleRef.get(ReadinessService).check()).resolves.toEqual({
      checks: { redis: "up" },
      failures: {},
      status: "ok",
    });
  });
});
