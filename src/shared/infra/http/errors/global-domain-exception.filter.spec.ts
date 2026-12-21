import type { ArgumentsHost } from "@nestjs/common";
import { NotFoundException } from "@nestjs/common";
import { ZodValidationException } from "nestjs-zod";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ResourceNotFoundError } from "@/shared/core/errors/common-errors";
import { AlsRequestContext } from "@/shared/infra/context/als-request-context";
import { IntegrationUnavailableError } from "@/shared/infra/resilience/integration-unavailable.error";
import { DomainErrorHttpException } from "./domain-error-http.exception";
import {
  ErrorMessageTranslator,
  type TranslatableMessage,
} from "./error-message-translator";
import { GlobalDomainExceptionFilter } from "./global-domain-exception.filter";
import { getHttpErrorContext } from "./http-error-context";

interface FakeReply {
  body?: string;
  headers: Record<string, string>;
  sent: boolean;
  statusCode?: number;
}

const setup = (options: { sent?: boolean; url?: string } = {}) => {
  const request = { url: options.url ?? "/users/u-1?include=roles" };
  const reply: FakeReply = { headers: {}, sent: options.sent ?? false };
  const fastifyReply = {
    header(name: string, value: string) {
      reply.headers[name] = value;
      return this;
    },
    send(body: string) {
      reply.body = body;
      reply.sent = true;
      return this;
    },
    get sent() {
      return reply.sent;
    },
    status(code: number) {
      reply.statusCode = code;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => fastifyReply,
    }),
  } as unknown as ArgumentsHost;

  return { host, reply, request };
};

const bodyOf = (reply: FakeReply) => JSON.parse(reply.body ?? "null");

/** Echoes the key, so `detail` is predictable without real dictionaries. */
class KeyEchoTranslator extends ErrorMessageTranslator {
  translate(message: TranslatableMessage): string {
    return message.i18nKey;
  }
}

const CORRELATION_ID = "0190a6b2-3c4d-7e8f-9a0b-1c2d3e4f5a6c";

describe("GlobalDomainExceptionFilter", () => {
  const requestContext = new AlsRequestContext();
  const filter = new GlobalDomainExceptionFilter(
    new KeyEchoTranslator(),
    requestContext
  );

  it("renders DomainErrorHttpException with the DomainError status and code", () => {
    const { host, reply, request } = setup();
    const exception = new DomainErrorHttpException(
      new ResourceNotFoundError("User", "u-1")
    );

    filter.catch(exception, host);

    expect(reply.statusCode).toBe(404);
    expect(reply.headers["content-type"]).toBe(
      "application/problem+json; charset=utf-8"
    );
    expect(bodyOf(reply)).toEqual({
      code: "COMMON.RESOURCE_NOT_FOUND",
      correlationId: null,
      detail: "errors.common.resource_not_found",
      instance: "/users/u-1",
      status: 404,
      timestamp: expect.any(String),
      title: "Not Found",
      traceId: null,
      type: "about:blank",
    });
    expect(reply.body).not.toContain("stack");
    expect(reply.body).not.toContain("args");
    expect(getHttpErrorContext(request)).toEqual({
      code: "COMMON.RESOURCE_NOT_FOUND",
      exception,
      i18nKey: "errors.common.resource_not_found",
      status: 404,
    });
  });

  it("renders a Nest HttpException with the equivalent COMMON code", () => {
    const { host, reply } = setup({ url: "/missing" });

    filter.catch(new NotFoundException("Cannot GET /missing"), host);

    expect(reply.statusCode).toBe(404);
    expect(bodyOf(reply)).toMatchObject({
      code: "COMMON.ROUTE_NOT_FOUND",
      detail: "errors.common.route_not_found",
      instance: "/missing",
    });
    expect(reply.body).not.toContain("Cannot GET");
  });

  it("renders a ZodValidationException as 400 COMMON.VALIDATION_FAILED with errors", () => {
    const { host, reply } = setup({ url: "/widgets" });
    const zodError = z.object({ name: z.string() }).safeParse({}).error;

    filter.catch(new ZodValidationException(zodError), host);

    expect(reply.statusCode).toBe(400);
    expect(bodyOf(reply)).toMatchObject({
      code: "COMMON.VALIDATION_FAILED",
      detail: "errors.common.validation_failed",
      errors: [
        { code: "invalid_type", message: expect.any(String), path: "name" },
      ],
      status: 400,
    });
  });

  it("renders an unknown exception as 500 without leaking its message", () => {
    const { host, reply, request } = setup();
    const exception = new Error("db password=secret");

    filter.catch(exception, host);

    expect(reply.statusCode).toBe(500);
    expect(bodyOf(reply)).toMatchObject({
      code: "COMMON.INTERNAL_ERROR",
      detail: "errors.common.internal_error",
      status: 500,
      title: "Internal Server Error",
    });
    expect(reply.body).not.toContain("secret");
    expect(reply.body).not.toContain("stack");
    expect(getHttpErrorContext(request)).toMatchObject({
      code: "COMMON.INTERNAL_ERROR",
      exception,
      i18nKey: "errors.common.internal_error",
      status: 500,
    });
  });

  it("builds detail through the ErrorMessageTranslator port", () => {
    const translate = vi.fn(
      (message: TranslatableMessage) => `translated:${message.i18nKey}`
    );
    class FakeTranslator extends ErrorMessageTranslator {
      translate = translate;
    }
    const { host, reply } = setup();

    new GlobalDomainExceptionFilter(new FakeTranslator(), requestContext).catch(
      new DomainErrorHttpException(new ResourceNotFoundError("User", "u-1")),
      host
    );

    expect(translate).toHaveBeenCalledWith(
      {
        args: { id: "u-1", resource: "User" },
        i18nKey: "errors.common.resource_not_found",
      },
      host
    );
    expect(bodyOf(reply).detail).toBe(
      "translated:errors.common.resource_not_found"
    );
  });

  it("fills correlationId from the current RequestContext", () => {
    const { host, reply } = setup();

    requestContext.run(
      {
        actor: {
          actorId: null,
          actorType: "ANONYMOUS",
          ipAddress: "127.0.0.1",
          userAgent: null,
        },
        correlationId: CORRELATION_ID,
        tenantId: null,
      },
      () => filter.catch(new Error("boom"), host)
    );

    expect(bodyOf(reply).correlationId).toBe(CORRELATION_ID);
  });

  it("renders an unavailable integration as 503 with Retry-After, never naming it", () => {
    const { host, reply } = setup({ url: "/payments" });

    filter.catch(
      new IntegrationUnavailableError({
        cause: new Error(
          "Execution prevented because the circuit breaker is open"
        ),
        integration: "payment.stripe",
        reason: "circuit_open",
        retryAfterSeconds: 30,
      }),
      host
    );

    expect(reply.statusCode).toBe(503);
    expect(reply.headers["Retry-After"]).toBe("30");
    expect(bodyOf(reply)).toMatchObject({
      code: "COMMON.SERVICE_UNAVAILABLE",
      detail: "errors.common.service_unavailable",
      status: 503,
      title: "Service Unavailable",
    });
    expect(reply.body).not.toContain("stripe");
    expect(reply.body).not.toContain("circuit");
  });

  it("sends no Retry-After when the error has none", () => {
    const { host, reply } = setup();

    filter.catch(new Error("boom"), host);

    expect(reply.headers["Retry-After"]).toBeUndefined();
  });

  it("does not write when the reply was already sent", () => {
    const { host, reply, request } = setup({ sent: true });

    filter.catch(new Error("late"), host);

    expect(reply.body).toBeUndefined();
    expect(getHttpErrorContext(request)).toMatchObject({ status: 500 });
  });
});
