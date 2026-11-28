import type { DomainError } from "@/shared/core/errors/domain-error";

/**
 * HTTP-boundary exception that wraps a `DomainError` so the
 * `GlobalDomainExceptionFilter` can turn it into Problem Details (ADR-0029).
 *
 * It extends `Error` on purpose: it is **not** a `DomainError`, and throwing
 * it does not break ADR-0026 (which forbids throwing the `DomainError` itself).
 * Only controllers create it, through `unwrapOrThrow`. Its stack is never
 * serialized nor logged: a `DomainError` is always a 4xx (ADR-0013).
 */
export class DomainErrorHttpException extends Error {
  readonly domainError: DomainError;

  constructor(domainError: DomainError) {
    super(domainError.code);
    this.name = "DomainErrorHttpException";
    this.domainError = domainError;
  }
}
