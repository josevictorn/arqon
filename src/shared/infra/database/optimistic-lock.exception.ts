/**
 * Thrown by a repository when its conditional save
 * (`UPDATE … WHERE id = $1 AND version = $expected`) affects no row: another
 * transaction changed the aggregate since it was read (ADR-0030, 3A).
 *
 * Infra only: use cases never catch it. The `UnitOfWork` rolls back and turns
 * it into `left(new ConcurrencyError(resource, id))`.
 */
export class OptimisticLockException extends Error {
  readonly resource: string;
  readonly id: string;

  constructor(resource: string, id: string, expectedVersion: number) {
    super(
      `${resource} ${id} is no longer at version ${expectedVersion}: concurrent update.`
    );
    this.name = "OptimisticLockException";
    this.resource = resource;
    this.id = id;
  }
}
