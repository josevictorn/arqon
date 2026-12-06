import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import {
  type RequestContext,
  RequestContextNotActiveError,
} from "@/shared/application/context/request-context.port";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { AlsRequestContext } from "./als-request-context";

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

const contextOf = (
  correlationId: string,
  tenantId: string | null = null
): RequestContext => ({
  actor: {
    actorId: null,
    actorType: "ANONYMOUS",
    ipAddress: "127.0.0.1",
    userAgent: "vitest",
  },
  correlationId,
  tenantId,
});

describe("AlsRequestContext", () => {
  it("exposes the context inside run", () => {
    const context = new AlsRequestContext();
    const initial = contextOf("corr-1", "org-1");

    context.run(initial, () => {
      expect(context.current()).toEqual(initial);
      expect(context.correlationId).toBe("corr-1");
      expect(context.tenantId).toBe("org-1");
      expect(context.actor).toEqual(initial.actor);
    });
  });

  it("returns the value of fn", async () => {
    const context = new AlsRequestContext();

    expect(context.run(contextOf("c"), () => 42)).toBe(42);
    await expect(
      context.run(contextOf("c"), async () => context.correlationId)
    ).resolves.toBe("c");
  });

  it("keeps 50 concurrent runs with interleaved awaits isolated", async () => {
    const context = new AlsRequestContext();

    const runs = Array.from({ length: 50 }, (_, index) =>
      context.run(contextOf(`corr-${index}`, `org-${index}`), async () => {
        await sleep((50 - index) % 7);
        const first = context.current();
        await Promise.resolve();
        await sleep(index % 5);
        if (index % 2 === 0) {
          context.setTenant(`org-${index}-changed`);
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        return { first, last: context.current() };
      })
    );

    const results = await Promise.all(runs);

    results.forEach(({ first, last }, index) => {
      expect(first?.correlationId).toBe(`corr-${index}`);
      expect(first?.tenantId).toBe(`org-${index}`);
      expect(last?.correlationId).toBe(`corr-${index}`);
      expect(last?.tenantId).toBe(
        index % 2 === 0 ? `org-${index}-changed` : `org-${index}`
      );
    });
  });

  describe("outside any run", () => {
    const context = new AlsRequestContext();

    it("current() is undefined", () => {
      expect(context.current()).toBeUndefined();
    });

    it.each([
      ["correlationId", () => context.correlationId],
      ["tenantId", () => context.tenantId],
      ["actor", () => context.actor],
      ["setTenant", () => context.setTenant("org-1")],
      [
        "setActor",
        () =>
          context.setActor({
            actorId: "u-1",
            actorType: "USER",
            ipAddress: null,
            userAgent: null,
          }),
      ],
    ])("%s throws RequestContextNotActiveError", (operation, call) => {
      expect(call).toThrow(RequestContextNotActiveError);
      expect(call).toThrow(`RequestContext.${operation} called outside`);
    });

    it("does not see the context of a run that already finished", async () => {
      await context.run(contextOf("finished"), async () => {
        await sleep(1);
      });

      expect(context.current()).toBeUndefined();
    });
  });

  it("setTenant / setActor change only the current run and never the initial object", async () => {
    const context = new AlsRequestContext();
    const initial = contextOf("shared");
    const user = {
      actorId: "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6b",
      actorType: "USER" as const,
      ipAddress: "10.0.0.1",
      userAgent: "browser",
    };

    const [changed, untouched] = await Promise.all([
      context.run(initial, async () => {
        context.setTenant("org-a");
        context.setActor(user);
        await sleep(2);
        return context.current();
      }),
      context.run(initial, async () => {
        await sleep(1);
        return context.current();
      }),
    ]);

    expect(changed).toMatchObject({ actor: user, tenantId: "org-a" });
    expect(untouched).toEqual(initial);
    expect(initial.tenantId).toBeNull();
    expect(initial.actor.actorType).toBe("ANONYMOUS");
  });

  it("a nested run shadows the outer context and restores it afterwards", () => {
    const context = new AlsRequestContext();

    context.run(contextOf("outer"), () => {
      context.run(contextOf("inner"), () => {
        expect(context.correlationId).toBe("inner");
      });
      expect(context.correlationId).toBe("outer");
    });
  });

  it("current() returns a snapshot that does not change the store", () => {
    const context = new AlsRequestContext();

    context.run(contextOf("c", "org-1"), () => {
      const snapshot = context.current() as { tenantId: string | null };
      snapshot.tenantId = "tampered";

      expect(context.tenantId).toBe("org-1");
    });
  });

  describe("handle", () => {
    it("is a live view: sees tenant, actor and log attributes set after it was taken", () => {
      const context = new AlsRequestContext();
      const handle = context.run(contextOf("c"), () => {
        const live = context.handle();
        context.setTenant("org-late");
        context.mergeLogAttributes({ planId: "p-1" });
        context.mergeLogAttributes({ planId: "p-2", step: 2 });
        return live;
      });

      expect(handle.current()).toMatchObject({
        correlationId: "c",
        tenantId: "org-late",
      });
      expect(handle.logAttributes()).toEqual({ planId: "p-2", step: 2 });
    });

    it("returns copies that do not change the store", () => {
      const context = new AlsRequestContext();
      context.run(contextOf("c"), () => {
        const handle = context.handle();
        context.mergeLogAttributes({ a: 1 });
        (handle.logAttributes() as Record<string, unknown>).a = "tampered";
        expect(handle.logAttributes()).toEqual({ a: 1 });
      });
    });

    it("keeps log attributes out of current()", () => {
      const context = new AlsRequestContext();
      context.run(contextOf("c"), () => {
        context.mergeLogAttributes({ a: 1 });
        expect(context.current()).toEqual(contextOf("c"));
      });
    });

    it("throws RequestContextNotActiveError outside a unit of work", () => {
      expect(() => new AlsRequestContext().handle()).toThrow(
        RequestContextNotActiveError
      );
    });
  });

  describe("runAsSystem", () => {
    it("opens a SYSTEM context without tenant and with a new UUIDv7 correlation id", async () => {
      const context = new AlsRequestContext();

      const current = await context.runAsSystem(async () => {
        await sleep(1);
        return context.current();
      });

      expect(current).toEqual({
        actor: {
          actorId: null,
          actorType: "SYSTEM",
          ipAddress: null,
          userAgent: null,
        },
        correlationId: expect.stringMatching(UUID_V7),
        tenantId: null,
      });
      expect(UniqueEntityID.parse(current?.correlationId ?? "").isRight()).toBe(
        true
      );
    });

    it("gives each run its own correlation id", () => {
      const context = new AlsRequestContext();

      const first = context.runAsSystem(() => context.correlationId);
      const second = context.runAsSystem(() => context.correlationId);

      expect(first).not.toBe(second);
    });
  });
});
