import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { registerRequestContextHooks } from "./register-request-context-hooks";

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

describe("registerRequestContextHooks", () => {
  let app: FastifyInstance;
  const context = new AlsRequestContext();

  beforeEach(async () => {
    app = Fastify({ logger: false });
    registerRequestContextHooks(app, context);
    app.get("/context", () => ({ current: context.current() ?? null }));
    app.post("/context", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return { current: context.current() ?? null };
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("opens an ANONYMOUS context without tenant and echoes the correlation id", async () => {
    const response = await app.inject({
      headers: { "user-agent": "vitest-agent", "x-correlation-id": "req-1" },
      method: "GET",
      url: "/context",
    });

    expect(response.headers["x-correlation-id"]).toBe("req-1");
    expect(response.json().current).toEqual({
      actor: {
        actorId: null,
        actorType: "ANONYMOUS",
        ipAddress: "127.0.0.1",
        userAgent: "vitest-agent",
      },
      correlationId: "req-1",
      tenantId: null,
    });
  });

  it("keeps the context after the body is parsed (POST)", async () => {
    const response = await app.inject({
      headers: { "x-correlation-id": "req-post" },
      method: "POST",
      payload: { name: "widget" },
      url: "/context",
    });

    expect(response.json().current).toMatchObject({
      correlationId: "req-post",
    });
  });

  it("keeps the context after a body read from a real socket", async () => {
    const address = await app.listen({ host: "127.0.0.1", port: 0 });

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        fetch(`${address}/context`, {
          body: JSON.stringify({ index, padding: "x".repeat(64 * 1024) }),
          headers: {
            "content-type": "application/json",
            "x-correlation-id": `socket-${index}`,
          },
          method: "POST",
        }).then(
          (response) =>
            response.json() as Promise<{ current: { correlationId: string } }>
        )
      )
    );

    responses.forEach((body, index) => {
      expect(body.current).toMatchObject({ correlationId: `socket-${index}` });
    });
  });

  it("generates a UUIDv7 and a null user agent when the headers are missing", async () => {
    const response = await app.inject({
      headers: { "user-agent": undefined },
      method: "GET",
      url: "/context",
    });
    const correlationId = response.headers["x-correlation-id"];

    expect(correlationId).toMatch(UUID_V7);
    expect(response.json().current).toMatchObject({
      actor: { userAgent: null },
      correlationId,
    });
  });

  it("leaves no context behind once the request ends", async () => {
    await app.inject({ method: "GET", url: "/context" });

    expect(context.current()).toBeUndefined();
  });
});
