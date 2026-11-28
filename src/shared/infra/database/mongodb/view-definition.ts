import type { IndexDescription } from "mongodb";

/**
 * An index of a read-side view. `name` is mandatory: the synchronizer matches
 * declared and existing indexes by name, so it must never depend on the name
 * the driver/server would generate for the key.
 */
export type ViewIndex = IndexDescription & { readonly name: string };

/**
 * Declares a MongoDB view collection and its indexes (including TTL). Each
 * module registers its views with `MongoReadModule.forFeature([...])`, usually
 * from `infra/persistence/mongodb/schemas/`.
 */
export interface ViewDefinition {
  readonly collection: string;
  readonly indexes: readonly ViewIndex[];
}
