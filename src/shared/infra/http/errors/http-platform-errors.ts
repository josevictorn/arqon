import type {
  DomainErrorCode,
  DomainErrorI18nKey,
} from "@/shared/core/errors/domain-error";

export interface HttpPlatformError {
  readonly code: DomainErrorCode;
  readonly i18nKey: DomainErrorI18nKey;
}

export const INTERNAL_ERROR: HttpPlatformError = {
  code: "COMMON.INTERNAL_ERROR",
  i18nKey: "errors.common.internal_error",
};

/**
 * An external provider is unavailable for now: circuit open, bulkhead full,
 * timeout or retries exhausted (ADR-0035). The only `5xx` besides
 * `INTERNAL_ERROR`.
 */
export const SERVICE_UNAVAILABLE: HttpPlatformError = {
  code: "COMMON.SERVICE_UNAVAILABLE",
  i18nKey: "errors.common.service_unavailable",
};

/** Fallback for a platform 4xx without a dedicated code. */
export const BAD_REQUEST: HttpPlatformError = {
  code: "COMMON.BAD_REQUEST",
  i18nKey: "errors.common.bad_request",
};

/** Body that cannot be parsed (e.g. invalid JSON). */
export const MALFORMED_REQUEST: HttpPlatformError = {
  code: "COMMON.MALFORMED_REQUEST",
  i18nKey: "errors.common.malformed_request",
};

export const METHOD_NOT_ALLOWED: HttpPlatformError = {
  code: "COMMON.METHOD_NOT_ALLOWED",
  i18nKey: "errors.common.method_not_allowed",
};

export const PAYLOAD_TOO_LARGE: HttpPlatformError = {
  code: "COMMON.PAYLOAD_TOO_LARGE",
  i18nKey: "errors.common.payload_too_large",
};

export const UNSUPPORTED_MEDIA_TYPE: HttpPlatformError = {
  code: "COMMON.UNSUPPORTED_MEDIA_TYPE",
  i18nKey: "errors.common.unsupported_media_type",
};

const PLATFORM_ERRORS_BY_STATUS: ReadonlyMap<number, HttpPlatformError> =
  new Map([
    [400, MALFORMED_REQUEST],
    [405, METHOD_NOT_ALLOWED],
    [413, PAYLOAD_TOO_LARGE],
    [415, UNSUPPORTED_MEDIA_TYPE],
  ]);

/** Fixed code for a platform 4xx other than `404` (ADR-0029 mapping table). */
export const platformErrorFor = (status: number): HttpPlatformError =>
  PLATFORM_ERRORS_BY_STATUS.get(status) ?? BAD_REQUEST;
