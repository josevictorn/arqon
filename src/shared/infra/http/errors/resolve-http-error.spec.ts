import {
  BadRequestException,
  HttpException,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { ResourceNotFoundError } from "@/shared/core/errors/common-errors";
import { DomainErrorHttpException } from "./domain-error-http.exception";
import { resolveHttpError } from "./resolve-http-error";

const internal = {
  args: {},
  code: "COMMON.INTERNAL_ERROR",
  i18nKey: "errors.common.internal_error",
  status: 500,
};

const fastifyError = (statusCode: unknown) =>
  Object.assign(new Error("Body is too large"), { statusCode });

describe("resolveHttpError", () => {
  it("maps DomainErrorHttpException to the wrapped DomainError", () => {
    const exception = new DomainErrorHttpException(
      new ResourceNotFoundError("User", "u-1")
    );

    expect(resolveHttpError(exception)).toEqual({
      args: { id: "u-1", resource: "User" },
      code: "COMMON.RESOURCE_NOT_FOUND",
      i18nKey: "errors.common.resource_not_found",
      status: 404,
    });
  });

  it("maps a Nest 404 to COMMON.ROUTE_NOT_FOUND", () => {
    expect(resolveHttpError(new NotFoundException("Cannot GET /x"))).toEqual({
      args: {},
      code: "COMMON.ROUTE_NOT_FOUND",
      i18nKey: "errors.common.route_not_found",
      status: 404,
    });
  });

  it.each([
    [new BadRequestException(), 400, "COMMON.MALFORMED_REQUEST"],
    [new HttpException("x", 405), 405, "COMMON.METHOD_NOT_ALLOWED"],
    [new PayloadTooLargeException(), 413, "COMMON.PAYLOAD_TOO_LARGE"],
    [new HttpException("x", 415), 415, "COMMON.UNSUPPORTED_MEDIA_TYPE"],
    [new HttpException("x", 418), 418, "COMMON.BAD_REQUEST"],
  ])(
    "maps a Nest %s 4xx to a fixed platform code",
    (exception, status, code) => {
      expect(resolveHttpError(exception)).toMatchObject({ code, status });
    }
  );

  it("maps a Fastify error by its statusCode", () => {
    expect(resolveHttpError(fastifyError(413))).toEqual({
      args: {},
      code: "COMMON.PAYLOAD_TOO_LARGE",
      i18nKey: "errors.common.payload_too_large",
      status: 413,
    });
  });

  it.each([
    ["a plain Error", new Error("db password=secret")],
    ["a Nest 500", new InternalServerErrorException()],
    ["a Nest 503", new ServiceUnavailableException()],
    ["a Fastify 5xx", fastifyError(502)],
    ["a non-numeric statusCode", fastifyError("413")],
    ["a non-Error value", "boom"],
    [
      "a thrown DomainError (forbidden by ADR-0026)",
      new ResourceNotFoundError("User", "u-1"),
    ],
  ])("maps %s to 500 COMMON.INTERNAL_ERROR", (_label, exception) => {
    expect(resolveHttpError(exception)).toEqual(internal);
  });
});
