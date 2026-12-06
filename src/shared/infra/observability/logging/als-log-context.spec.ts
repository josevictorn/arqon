import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { RequestContext } from "@/shared/application/context/request-context.port";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { AlsLogContext } from "./als-log-context";

const contextOf = (correlationId: string): RequestContext => ({
  actor: {
    actorId: null,
    actorType: "ANONYMOUS",
    ipAddress: null,
    userAgent: null,
  },
  correlationId,
  tenantId: null,
});

describe("AlsLogContext", () => {
  const requestContext = new AlsRequestContext();
  const logContext = new AlsLogContext(requestContext);

  it("keeps the attributes of two concurrent requests apart", async () => {
    const runOf = (name: string, delays: readonly number[]) =>
      requestContext.run(contextOf(name), async () => {
        const handle = requestContext.handle();
        logContext.set({ request: name });
        await sleep(delays[0]);
        logContext.set({ [`only-${name}`]: true, step: `${name}-1` });
        await sleep(delays[1]);
        logContext.set({ step: `${name}-2` });
        return handle.logAttributes();
      });

    const [a, b] = await Promise.all([runOf("a", [5, 1]), runOf("b", [1, 5])]);

    expect(a).toEqual({ "only-a": true, request: "a", step: "a-2" });
    expect(b).toEqual({ "only-b": true, request: "b", step: "b-2" });
  });

  it("does nothing outside a unit of work", () => {
    expect(() => logContext.set({ ignored: true })).not.toThrow();
    expect(requestContext.mergeLogAttributes({ ignored: true })).toBe(false);
  });
});
