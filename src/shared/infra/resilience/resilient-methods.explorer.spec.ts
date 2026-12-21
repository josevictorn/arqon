import { Global, Injectable, Module } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvService } from "@/shared/infra/config/env.service";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import { IntegrationUnavailableError } from "./integration-unavailable.error";
import { ResilienceModule } from "./resilience.module";
import { ResilienceRegistry } from "./resilience.registry";
import { Resilient } from "./resilient.decorator";
import {
  bindResilientMethod,
  ResilientSignatureError,
} from "./resilient-methods.explorer";
import { TransientIntegrationError } from "./transient-integration.error";

const env = { get: () => "acme" } as unknown as EnvService;

/** Plays a provider that answers `status` (503 until `recover()`). */
@Injectable()
class FakeXyAdapter {
  private status = 503;
  readonly calls: Array<{ method: string; signal: unknown }> = [];

  /** The provider is back: `charge` succeeds. */
  recover(): void {
    this.status = 200;
  }

  @Resilient("x.y")
  async charge(amount: number, signal?: AbortSignal): Promise<number> {
    this.calls.push({ method: "charge", signal });
    await Promise.resolve();
    if (TransientIntegrationError.isTransientStatus(this.status)) {
      throw TransientIntegrationError.fromHttpStatus(this.status);
    }
    return amount;
  }

  @Resilient("x.y")
  async refund(signal?: AbortSignal): Promise<string> {
    this.calls.push({ method: "refund", signal });
    await Promise.resolve();
    return "refunded";
  }

  /** Not decorated: never goes through the policy. */
  async raw(): Promise<string> {
    this.calls.push({ method: "raw", signal: undefined });
    await Promise.resolve();
    throw TransientIntegrationError.network();
  }
}

@Injectable()
class FakeXzAdapter {
  calls = 0;

  @Resilient("x.z")
  async ping(signal?: AbortSignal): Promise<string> {
    this.calls += 1;
    await Promise.resolve();
    if (signal === undefined) {
      throw new Error("no signal");
    }
    return "pong";
  }

  /** Ends only when its signal aborts. */
  @Resilient("x.z")
  untilAborted(signal?: AbortSignal): Promise<string> {
    return new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  }
}

const FAKE_XZ_ALIAS = Symbol("FAKE_XZ_ALIAS");

@Global()
@Module({
  exports: [ROOT_LOGGER, MetricsRegistry],
  providers: [
    { provide: ROOT_LOGGER, useValue: pino({ level: "silent" }) },
    { provide: MetricsRegistry, useFactory: () => new MetricsRegistry(env) },
  ],
})
class TelemetryTestModule {}

/** Five failed calls of `charge`, one after the other. */
const openCircuitOf = async (adapter: FakeXyAdapter): Promise<void> => {
  for (let call = 0; call < 5; call += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each call must end before the next one, so the breaker sees them in order.
    await expect(adapter.charge(1)).rejects.toBeInstanceOf(
      TransientIntegrationError
    );
  }
};

describe("ResilientMethodsExplorer", () => {
  let moduleRef: TestingModule;
  let xy: FakeXyAdapter;
  let xz: FakeXzAdapter;

  beforeEach(async () => {
    // Retry delays of 0 ms: real timers, fast test.
    vi.spyOn(Math, "random").mockReturnValue(0);
    moduleRef = await Test.createTestingModule({
      imports: [TelemetryTestModule, ResilienceModule],
      providers: [
        FakeXyAdapter,
        FakeXzAdapter,
        { provide: FAKE_XZ_ALIAS, useExisting: FakeXzAdapter },
      ],
    }).compile();
    await moduleRef.init();
    xy = moduleRef.get(FakeXyAdapter);
    xz = moduleRef.get(FakeXzAdapter);
  });

  afterEach(async () => {
    await moduleRef.close();
    vi.restoreAllMocks();
  });

  it("retries a decorated method through the policy", async () => {
    await expect(xy.charge(1)).rejects.toBeInstanceOf(
      TransientIntegrationError
    );

    expect(xy.calls).toHaveLength(4);
  });

  it("shares one circuit between the methods of the same integration", async () => {
    await openCircuitOf(xy);
    const before = xy.calls.length;

    await expect(xy.refund()).rejects.toBeInstanceOf(
      IntegrationUnavailableError
    );
    expect(xy.calls).toHaveLength(before);
  });

  it("leaves another integration unaffected", async () => {
    await openCircuitOf(xy);

    await expect(xz.ping()).resolves.toBe("pong");
  });

  it("passes the signal of the attempt as the last argument", async () => {
    xy.recover();

    await expect(xy.charge(7)).resolves.toBe(7);

    expect(xy.calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("combines a signal of the caller with the one of the attempt", async () => {
    const caller = new AbortController();

    const pending = xz.untilAborted(caller.signal);
    caller.abort();

    await expect(pending).rejects.toThrow("aborted");
  });

  it("wraps an instance reachable by two tokens only once", async () => {
    const alias = moduleRef.get<FakeXzAdapter>(FAKE_XZ_ALIAS);

    expect(alias).toBe(xz);
    await expect(alias.ping()).resolves.toBe("pong");
    expect(xz.calls).toBe(1);
  });

  it("leaves undecorated methods raw", async () => {
    await expect(xy.raw()).rejects.toBeInstanceOf(TransientIntegrationError);

    expect(xy.calls).toHaveLength(1);
  });

  it("keeps `new Adapter()` raw, outside Nest", async () => {
    const adapter = new FakeXyAdapter();

    await expect(adapter.charge(1)).rejects.toBeInstanceOf(
      TransientIntegrationError
    );
    expect(adapter.calls).toEqual([{ method: "charge", signal: undefined }]);
  });
});

describe("bindResilientMethod", () => {
  it("refuses a method with no parameter for the signal", () => {
    const registry = { get: vi.fn() } as unknown as ResilienceRegistry;
    const instance = { noSignal: () => Promise.resolve() };

    expect(() =>
      bindResilientMethod(
        instance,
        "noSignal",
        instance.noSignal,
        { integration: "x.y" },
        registry
      )
    ).toThrow(ResilientSignatureError);
  });
});
