import { TraceFlags, trace } from "@opentelemetry/api";
import Fastify, { type FastifyInstance } from "fastify";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogContextPort } from "@/shared/application/logging/log-context.port";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { registerRequestContextHooks } from "@/shared/infra/http/context/register-request-context-hooks";
import { setHttpErrorContext } from "@/shared/infra/http/errors/http-error-context";
import { AlsLogContext } from "./als-log-context";
import {
  type CanonicalLogPolicy,
  type CompletedRequest,
  decideCanonicalLog,
  HTTP_REQUEST_COMPLETED_EVENT,
  registerCanonicalHttpLogHook,
} from "./canonical-http-log";
import { buildPinoOptions } from "./pino-options";

const POLICY: CanonicalLogPolicy = {
  random: () => 0.5,
  readSampleRate: 1,
  slowThresholdMs: 500,
};

const completed = (
  overrides: Partial<CompletedRequest> = {}
): CompletedRequest => ({
  durationMs: 10,
  method: "GET",
  path: "/users/1",
  statusCode: 200,
  ...overrides,
});

describe("decideCanonicalLog", () => {
  it.each([
    [200, "info"],
    [302, "info"],
    [400, "info"],
    [404, "info"],
    [409, "info"],
    [422, "info"],
    [401, "warn"],
    [403, "warn"],
    [429, "warn"],
    [500, "error"],
    [503, "error"],
  ] as const)("status %i → %s", (statusCode, level) => {
    expect(
      decideCanonicalLog(completed({ method: "POST", statusCode }), POLICY)
    ).toEqual({ emit: true, level, slow: false });
  });

  it("logs a slow request as warn with slow: true, and a slow 5xx as error", () => {
    expect(decideCanonicalLog(completed({ durationMs: 501 }), POLICY)).toEqual({
      emit: true,
      level: "warn",
      slow: true,
    });
    expect(
      decideCanonicalLog(
        completed({ durationMs: 501, statusCode: 500 }),
        POLICY
      )
    ).toEqual({ emit: true, level: "error", slow: true });
    expect(
      decideCanonicalLog(completed({ durationMs: 500 }), POLICY)
    ).toMatchObject({ slow: false });
  });

  it.each(["/health/live", "/health/ready", "/metrics"])(
    "silences %s below 400, even slow, and logs it from 400 on",
    (path) => {
      expect(decideCanonicalLog(completed({ path }), POLICY)).toEqual({
        emit: false,
      });
      expect(
        decideCanonicalLog(completed({ durationMs: 900, path }), POLICY)
      ).toEqual({ emit: false });
      expect(
        decideCanonicalLog(completed({ path, statusCode: 503 }), POLICY)
      ).toMatchObject({ emit: true, level: "error" });
    }
  );

  describe("sampling", () => {
    const sampled = (random: number, readSampleRate: number) => ({
      ...POLICY,
      random: () => random,
      readSampleRate,
    });

    it.each(["GET", "HEAD"])(
      "samples fast successful %s by LOG_READ_SAMPLE_RATE",
      (method) => {
        expect(
          decideCanonicalLog(completed({ method }), sampled(0.09, 0.1))
        ).toMatchObject({ emit: true });
        expect(
          decideCanonicalLog(completed({ method }), sampled(0.1, 0.1))
        ).toEqual({ emit: false });
        expect(
          decideCanonicalLog(completed({ method }), sampled(0, 0))
        ).toEqual({ emit: false });
        expect(
          decideCanonicalLog(completed({ method }), sampled(0.999, 1))
        ).toMatchObject({ emit: true });
      }
    );

    it.each([
      ["POST", 201, 10],
      ["PUT", 200, 10],
      ["PATCH", 200, 10],
      ["DELETE", 204, 10],
      ["GET", 404, 10],
      ["GET", 500, 10],
      ["GET", 200, 501],
    ])("never samples %s %i (%ims)", (method, statusCode, durationMs) => {
      expect(
        decideCanonicalLog(
          completed({ durationMs, method, statusCode }),
          sampled(0.99, 0)
        )
      ).toMatchObject({ emit: true });
    });

    it("defaults to Math.random", () => {
      expect(
        decideCanonicalLog(completed(), {
          readSampleRate: 0,
          slowThresholdMs: 500,
        })
      ).toEqual({ emit: false });
    });
  });
});

describe("registerCanonicalHttpLogHook", () => {
  const context = new AlsRequestContext();
  const logContext: LogContextPort = new AlsLogContext(context);
  let app: FastifyInstance;
  let lines: Record<string, unknown>[];

  beforeEach(async () => {
    lines = [];
    const logger = pino(
      buildPinoOptions({
        LOG_LEVEL: "info",
        NODE_ENV: "test",
        OTEL_SERVICE_NAME: "svc",
      }),
      { write: (line: string) => lines.push(JSON.parse(line)) }
    );
    app = Fastify({ logger: false });
    registerRequestContextHooks(app, context);
    registerCanonicalHttpLogHook(app, logger, {
      readSampleRate: 1,
      slowThresholdMs: 500,
    });
    app.get("/orgs/:orgId/users/:id", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      // Guards (T5.06) set tenant and actor after the hook captured the context.
      context.setTenant("org-1");
      context.setActor({
        actorId: "user-1",
        actorType: "USER",
        ipAddress: null,
        userAgent: null,
      });
      logContext.set({ planId: "p-1", statusCode: 999 });
      return { ok: true };
    });
    app.get("/boom", (request, reply) => {
      setHttpErrorContext(request, {
        code: "COMMON.INTERNAL_ERROR",
        exception: "not an Error",
        i18nKey: "errors.common.internal_error",
        status: 500,
      });
      reply.status(500).send({});
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it("reads the final tenant, actor and attributes; canonical fields win", async () => {
    await app.inject({
      headers: { "x-correlation-id": "corr-1" },
      method: "GET",
      url: "/orgs/org-1/users/u-9?token=abc",
    });
    await settle();

    expect(lines).toEqual([
      expect.objectContaining({
        correlationId: "corr-1",
        errorCode: null,
        event: HTTP_REQUEST_COMPLETED_EVENT,
        level: "info",
        method: "GET",
        msg: "GET /orgs/:orgId/users/:id 200",
        planId: "p-1",
        route: "/orgs/:orgId/users/:id",
        statusCode: 200,
        tenantId: "org-1",
        userId: "user-1",
      }),
    ]);
    expect(JSON.stringify(lines)).not.toContain("u-9");
    expect(JSON.stringify(lines)).not.toContain("abc");
  });

  it("has null trace ids when no span is active", async () => {
    await app.inject({ method: "GET", url: "/orgs/org-1/users/u-9" });
    await settle();

    expect(lines).toEqual([
      expect.objectContaining({ spanId: null, traceId: null }),
    ]);
  });

  it("carries the ids of the span active when the request arrived (T3.08b)", async () => {
    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const spanId = "00f067aa0ba902b7";
    // Active only while the request enters: the line must not read it later.
    const getActiveSpan = vi.spyOn(trace, "getActiveSpan").mockReturnValueOnce(
      trace.wrapSpanContext({
        spanId,
        traceFlags: TraceFlags.SAMPLED,
        traceId,
      })
    );

    await app.inject({ method: "GET", url: "/orgs/org-1/users/u-9" });
    await settle();
    getActiveSpan.mockRestore();

    expect(lines).toEqual([expect.objectContaining({ spanId, traceId })]);
  });

  it("wraps a non-Error exception of a 5xx into err", async () => {
    await app.inject({ method: "GET", url: "/boom" });
    await settle();

    expect(lines).toEqual([
      expect.objectContaining({
        err: expect.objectContaining({ message: "not an Error" }),
        level: "error",
        statusCode: 500,
      }),
    ]);
  });

  it("logs a request that never got a context with null context fields", async () => {
    const bare = Fastify({ logger: false });
    const logger = pino(
      { level: "info" },
      {
        write: (line: string) => lines.push(JSON.parse(line)),
      }
    );
    registerCanonicalHttpLogHook(bare, logger, {
      readSampleRate: 1,
      slowThresholdMs: 500,
    });
    await bare.ready();
    await bare.inject({ method: "GET", url: "/nothing" });
    await settle();
    await bare.close();

    expect(lines).toEqual([
      expect.objectContaining({
        correlationId: null,
        msg: "GET <unmatched> 404",
        route: null,
        statusCode: 404,
        tenantId: null,
        userId: null,
      }),
    ]);
  });
});
