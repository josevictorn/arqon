import { describe, expect, it } from "vitest";
import type { RequestContext } from "@/shared/application/context/request-context.port";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { PinoLoggerAdapter } from "./pino-logger.adapter";
import { createPinoLogger } from "./pino-options";
import { MAX_LOG_STRING_LENGTH } from "./sanitize-log-attributes";

const CONTEXT: RequestContext = {
  actor: {
    actorId: null,
    actorType: "ANONYMOUS",
    ipAddress: null,
    userAgent: null,
  },
  correlationId: "corr-1",
  tenantId: "org-1",
};

const setup = (level: "debug" | "info") => {
  const lines: Record<string, unknown>[] = [];
  const logger = createPinoLogger(
    { LOG_LEVEL: level, NODE_ENV: "test", OTEL_SERVICE_NAME: "svc" },
    { write: (line: string) => lines.push(JSON.parse(line)) }
  );
  const requestContext = new AlsRequestContext();
  return {
    adapter: new PinoLoggerAdapter(logger, requestContext),
    lines,
    requestContext,
  };
};

describe("PinoLoggerAdapter", () => {
  it("writes a sanitized debug line with the context of the unit of work", () => {
    const { adapter, lines, requestContext } = setup("debug");

    requestContext.run(CONTEXT, () => {
      adapter.debug("m".repeat(600), {
        correlationId: "spoofed",
        items: Array.from({ length: 20 }, (_, index) => index),
        password: "p",
      });
    });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      correlationId: "corr-1",
      level: "debug",
      password: "[REDACTED]",
      tenantId: "org-1",
    });
    expect(lines[0]?.msg).toHaveLength(MAX_LOG_STRING_LENGTH);
    expect(lines[0]?.items).toHaveLength(10);
  });

  it("logs outside a unit of work with null context fields", () => {
    const { adapter, lines } = setup("debug");

    adapter.debug("boot step");

    expect(lines[0]).toMatchObject({
      correlationId: null,
      msg: "boot step",
      tenantId: null,
    });
  });

  it("writes nothing when debug is off (LOG_LEVEL=info)", () => {
    const { adapter, lines } = setup("info");

    adapter.debug("hidden", { a: 1 });

    expect(lines).toEqual([]);
  });
});
