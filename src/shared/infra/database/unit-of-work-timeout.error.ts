/**
 * The work of `PrismaUnitOfWork.executeWithTimeout` did not settle in time and
 * its transaction was rolled back. Not a `DomainError` (ADR-0026).
 */
export class UnitOfWorkTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The unit of work did not finish within ${timeoutMs} ms.`);
    this.name = "UnitOfWorkTimeoutError";
  }
}
