import type { Entity } from "@/shared/core/domain/entity";
import { settle } from "./settle";

/**
 * In-memory state a `FakeUnitOfWork` can roll back: `snapshot()` returns the
 * function that restores the state as it was at that moment.
 */
export interface InMemoryTransactional {
  snapshot: () => () => void;
}

/** A tenant-data lookup without `organizationId` (ADR-0017, rule 2). */
export class MissingOrganizationIdError extends Error {
  constructor(operation: string) {
    super(
      `${operation} needs an explicit organizationId: tenant data is never looked up by id alone (ADR-0017).`
    );
    this.name = "MissingOrganizationIdError";
  }
}

/**
 * Base of the in-memory repositories of unit tests (T3.11): entities stored
 * by id. Enlist it in the `FakeUnitOfWork` (`repositories`) so a `Left` or an
 * exception undoes the saves and deletes of the work.
 *
 * Stores references, like an identity map: rollback restores which entities
 * exist, not changes made to an entity object in place. Rebuild the entity
 * in the test when that matters.
 */
export class InMemoryRepository<TEntity extends Entity<unknown>>
  implements InMemoryTransactional
{
  protected items = new Map<string, TEntity>();

  /** Every stored entity, in insertion order. */
  get all(): TEntity[] {
    return [...this.items.values()];
  }

  save(entity: TEntity): Promise<void> {
    this.items.set(entity.id.toString(), entity);
    return Promise.resolve();
  }

  delete(entity: TEntity): Promise<void> {
    this.items.delete(entity.id.toString());
    return Promise.resolve();
  }

  snapshot(): () => void {
    const saved = new Map(this.items);
    return () => {
      this.items = saved;
    };
  }

  /** For data without a tenant; tenant data uses the scoped base below. */
  protected findStoredById(id: string): TEntity | null {
    return this.items.get(id) ?? null;
  }
}

/**
 * Base for tenant data: every lookup **requires** `organizationId` and only
 * sees entities of that organization, mirroring the explicit `where` of the
 * real repositories (ADR-0017). An empty `organizationId` throws instead of
 * silently matching nothing (or everything).
 */
export class TenantScopedInMemoryRepository<
  TEntity extends Entity<unknown>,
> extends InMemoryRepository<TEntity> {
  constructor(private readonly organizationIdOf: (entity: TEntity) => string) {
    super();
  }

  /** Rejects with `MissingOrganizationIdError` on an empty organization id. */
  findById(organizationId: string, id: string): Promise<TEntity | null> {
    return settle(() => {
      const scoped = this.requireOrganizationId("findById", organizationId);
      const entity = this.findStoredById(id);
      return entity !== null && this.organizationIdOf(entity) === scoped
        ? entity
        : null;
    });
  }

  /** Entities of `organizationId` that match `predicate`. */
  protected findManyInOrganization(
    operation: string,
    organizationId: string,
    predicate: (entity: TEntity) => boolean = () => true
  ): TEntity[] {
    const scoped = this.requireOrganizationId(operation, organizationId);
    return this.all.filter(
      (entity) => this.organizationIdOf(entity) === scoped && predicate(entity)
    );
  }

  /** @throws MissingOrganizationIdError on an empty or missing id. */
  protected requireOrganizationId(
    operation: string,
    organizationId: string | null | undefined
  ): string {
    if (typeof organizationId !== "string" || organizationId.length === 0) {
      throw new MissingOrganizationIdError(operation);
    }
    return organizationId;
  }
}
