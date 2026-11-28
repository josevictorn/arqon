import { Injectable } from "@nestjs/common";
import type { ViewDefinition } from "./view-definition";

/** Thrown at boot when two `forFeature` calls declare the same collection. */
export class DuplicateViewDefinitionError extends Error {
  readonly collection: string;

  constructor(collection: string) {
    super(`MongoDB view "${collection}" is declared more than once.`);
    this.name = "DuplicateViewDefinitionError";
    this.collection = collection;
  }
}

/** Every view declared through `MongoReadModule.forFeature`, by collection. */
@Injectable()
export class ViewRegistry {
  private readonly byCollection = new Map<string, ViewDefinition>();

  register(views: readonly ViewDefinition[]): void {
    for (const view of views) {
      if (this.byCollection.has(view.collection)) {
        throw new DuplicateViewDefinitionError(view.collection);
      }
      this.byCollection.set(view.collection, view);
    }
  }

  views(): readonly ViewDefinition[] {
    return [...this.byCollection.values()];
  }
}
