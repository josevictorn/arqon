import { faker } from "@faker-js/faker";
import { describe, expect, it } from "vitest";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { fakeUuidV7 } from "./fake-ids";
import { makeTestWidget, type TestWidget } from "./test-widget.factory";

const snapshot = (widget: TestWidget) => ({
  id: widget.id.toString(),
  name: widget.name,
  organizationId: widget.organizationId,
  quantity: widget.quantity,
  version: widget.version,
});

describe("makeTestWidget", () => {
  it("builds the same widget, id included, from the same seed", () => {
    faker.seed(42);
    const first = [makeTestWidget(), makeTestWidget()].map(snapshot);
    faker.seed(42);
    const second = [makeTestWidget(), makeTestWidget()].map(snapshot);

    expect(second).toEqual(first);
    expect(first[0]).not.toEqual(first[1]);
  });

  it("builds different data from another seed", () => {
    faker.seed(1);
    const one = snapshot(makeTestWidget());
    faker.seed(2);
    const two = snapshot(makeTestWidget());

    expect(two).not.toEqual(one);
  });

  it("applies overrides on top of the generated data", () => {
    const id = UniqueEntityID.create();

    const widget = makeTestWidget({ id, quantity: 7, version: 3 });

    expect(widget.id).toBe(id);
    expect(widget.quantity).toBe(7);
    expect(widget.version).toBe(3);
    expect(widget.name.length).toBeGreaterThan(0);
  });

  it("generates ids that the domain accepts as UUIDv7", () => {
    for (let index = 0; index < 50; index += 1) {
      expect(UniqueEntityID.parse(fakeUuidV7()).isRight()).toBe(true);
    }
  });
});

describe("faker seed per test (test/support/faker-seed.ts)", () => {
  // Both tests have the same name in different describes: different seeds.
  const generated: string[] = [];

  describe("first", () => {
    it("draws a value", () => {
      generated.push(faker.string.alphanumeric(16));
    });
  });

  describe("second", () => {
    it("draws a value", () => {
      generated.push(faker.string.alphanumeric(16));
      expect(generated[1]).not.toBe(generated[0]);
    });
  });
});
