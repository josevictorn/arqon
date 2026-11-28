import { describe, expect, it } from "vitest";
import { DuplicateViewDefinitionError, ViewRegistry } from "./view-registry";

const NAMES_COLLECTION = /a_views/u;

describe("ViewRegistry", () => {
  it("keeps the views of every registration", () => {
    const registry = new ViewRegistry();
    const a = { collection: "a_views", indexes: [] };
    const b = { collection: "b_views", indexes: [] };

    registry.register([a]);
    registry.register([b]);

    expect(registry.views()).toEqual([a, b]);
  });

  it("rejects a collection declared twice, naming it", () => {
    const registry = new ViewRegistry();
    registry.register([{ collection: "a_views", indexes: [] }]);

    expect(() =>
      registry.register([{ collection: "a_views", indexes: [] }])
    ).toThrow(DuplicateViewDefinitionError);
    expect(() =>
      registry.register([{ collection: "a_views", indexes: [] }])
    ).toThrow(NAMES_COLLECTION);
  });
});
