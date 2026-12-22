import { describe, expect, it } from "vitest";
import { RequestContextNotActiveError } from "@/shared/application/context/request-context.port";
import { FAKE_USER_ACTOR, FakeRequestContext } from "./fake-request-context";

const ORG = "0190a5d2-6f1e-7c3a-9b4d-000000000001";
const SYSTEM = {
  actorId: null,
  actorType: "SYSTEM",
  ipAddress: null,
  userAgent: null,
} as const;

describe("FakeRequestContext", () => {
  it("starts active with a user, no tenant and a correlation id", () => {
    const context = new FakeRequestContext();

    expect(context.actor).toEqual(FAKE_USER_ACTOR);
    expect(context.tenantId).toBeNull();
    expect(context.correlationId).toEqual(expect.any(String));
  });

  it("takes overrides and lets the test change tenant, actor and fields", () => {
    const context = new FakeRequestContext({ correlationId: "corr-1" });

    context.setTenant(ORG);
    context.setActor(SYSTEM);
    context.set({ correlationId: "corr-2" });

    expect(context.current()).toEqual({
      actor: SYSTEM,
      correlationId: "corr-2",
      tenantId: ORG,
    });
  });

  it("returns a copy from current()", () => {
    const context = new FakeRequestContext();
    const snapshot = context.current();

    context.setTenant(ORG);

    expect(snapshot?.tenantId).toBeNull();
  });

  it("behaves as outside a unit of work when inactive", () => {
    const context = FakeRequestContext.inactive();

    expect(context.current()).toBeUndefined();
    expect(() => context.actor).toThrow(RequestContextNotActiveError);
    expect(() => context.correlationId).toThrow(RequestContextNotActiveError);
    expect(() => context.tenantId).toThrow(RequestContextNotActiveError);
    expect(() => context.setTenant(ORG)).toThrow(RequestContextNotActiveError);
    expect(() => context.setActor(SYSTEM)).toThrow(
      RequestContextNotActiveError
    );
  });

  it("set() starts a context from the defaults when inactive", () => {
    const context = FakeRequestContext.inactive();

    context.set({ tenantId: ORG });

    expect(context.current()).toMatchObject({
      actor: FAKE_USER_ACTOR,
      tenantId: ORG,
    });
  });
});
