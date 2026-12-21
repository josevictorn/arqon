import { HttpException, HttpStatus } from "@nestjs/common";
import { ZodValidationException } from "nestjs-zod";
import {
  RouteNotFoundError,
  ValidationFailedError,
} from "@/shared/core/errors/common-errors";
import type {
  DomainErrorArgs,
  DomainErrorCode,
  DomainErrorI18nKey,
} from "@/shared/core/errors/domain-error";
import { IntegrationUnavailableError } from "@/shared/infra/resilience/integration-unavailable.error";
import { TransientIntegrationError } from "@/shared/infra/resilience/transient-integration.error";
import { DomainErrorHttpException } from "./domain-error-http.exception";
import {
  type HttpPlatformError,
  INTERNAL_ERROR,
  platformErrorFor,
  SERVICE_UNAVAILABLE,
} from "./http-platform-errors";
import {
  type ValidationErrorItem,
  validationErrorItemsOf,
} from "./validation-error-items";

export interface ResolvedHttpError {
  readonly args: DomainErrorArgs;
  readonly code: DomainErrorCode;
  readonly errors?: readonly ValidationErrorItem[];
  readonly i18nKey: DomainErrorI18nKey;
  /** Seconds for the `Retry-After` header, when known. */
  readonly retryAfterSeconds?: number;
  readonly status: number;
}

const NO_ARGS: DomainErrorArgs = Object.freeze({});

const fromPlatform = (
  status: number,
  error: HttpPlatformError
): ResolvedHttpError => ({
  args: NO_ARGS,
  code: error.code,
  i18nKey: error.i18nKey,
  status,
});

const INTERNAL: ResolvedHttpError = fromPlatform(
  HttpStatus.INTERNAL_SERVER_ERROR,
  INTERNAL_ERROR
);

const isClientErrorStatus = (status: number): boolean =>
  Number.isInteger(status) && status >= 400 && status < 500;

const statusCodeOf = (exception: unknown): number | undefined => {
  if (exception instanceof HttpException) {
    return exception.getStatus();
  }
  if (exception instanceof Error && "statusCode" in exception) {
    const { statusCode } = exception;
    return typeof statusCode === "number" ? statusCode : undefined;
  }
  return undefined;
};

export const resolveHttpError = (exception: unknown): ResolvedHttpError => {
  if (exception instanceof DomainErrorHttpException) {
    const { args, code, httpStatus, i18nKey } = exception.domainError;
    return { args, code, i18nKey, status: httpStatus };
  }
  if (exception instanceof ZodValidationException) {
    const { args, code, httpStatus, i18nKey } = new ValidationFailedError();
    return {
      args,
      code,
      errors: validationErrorItemsOf(exception),
      i18nKey,
      status: httpStatus,
    };
  }

  if (exception instanceof IntegrationUnavailableError) {
    const unavailable = fromPlatform(
      HttpStatus.SERVICE_UNAVAILABLE,
      SERVICE_UNAVAILABLE
    );
    return exception.retryAfterSeconds === undefined
      ? unavailable
      : { ...unavailable, retryAfterSeconds: exception.retryAfterSeconds };
  }
  if (exception instanceof TransientIntegrationError) {
    return fromPlatform(HttpStatus.SERVICE_UNAVAILABLE, SERVICE_UNAVAILABLE);
  }

  const status = statusCodeOf(exception);
  if (status === undefined || !isClientErrorStatus(status)) {
    return INTERNAL;
  }
  if (status === HttpStatus.NOT_FOUND) {
    const { args, code, i18nKey } = new RouteNotFoundError();
    return { args, code, i18nKey, status };
  }
  return fromPlatform(status, platformErrorFor(status));
};
