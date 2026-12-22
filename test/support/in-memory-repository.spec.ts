import { describe, expect, it } from "vitest";
import {
  makeTestWidget,
  type TestWidget,
} from "@/test/factories/test-widget.factory";
import {
  InMemoryRepository,
  MissingOrganizationIdError,
  TenantScopedInMemoryRepository,
} from "./in-memory-repository";

const ORG_A = "0190a5d2-6f1e-7c3a-9b4d-00000000000a";
const ORG_B = "0190a5d2-6f1e-7c3a-9b4d-00000000000b";

class InMemoryTestWidgetRepository extends TenantScopedInMemoryRepository<TestWidget> {
  constructor() {
    super((widget) => widget.organizationId);
  }

  findByName(organizationId: string, name: string): TestWidget[] {
    return this.findManyInOrganization(
      "findByName",
      organizationId,
      (widget) => widget.name === name
    );
  }

  listAll(organizationId: string): TestWidget[] {
    return this.findManyInOrganization("listAll", organizationId);
  }
}

describe("InMemoryRepository", () => {
  it("stores by id, replaces on save and deletes", async () => {
    const repository = new InMemoryRepository<TestWidget>();
    const widget = makeTestWidget();
    const other = makeTestWidget();

    await repository.save(widget);
    await repository.save(other);
    await repository.save(widget);
    await repository.delete(other);

    expect(repository.all).toEqual([widget]);
  });

  it("restores the stored entities from a snapshot", async () => {
    const repository = new InMemoryRepository<TestWidget>();
    const kept = makeTestWidget();
    await repository.save(kept);

    const restore = repository.snapshot();
    await repository.save(makeTestWidget());
    await repository.delete(kept);
    restore();

    expect(repository.all).toEqual([kept]);
  });
});

describe("TenantScopedInMemoryRepository", () => {
  it("finds an entity only inside its own organization", async () => {
    const repository = new InMemoryTestWidgetRepository();
    const widget = makeTestWidget({ organizationId: ORG_A });
    await repository.save(widget);
    const id = widget.id.toString();

    await expect(repository.findById(ORG_A, id)).resolves.toBe(widget);
    await expect(repository.findById(ORG_B, id)).resolves.toBeNull();
    await expect(repository.findById(ORG_A, "missing")).resolves.toBeNull();
  });

  it("filters lists by organization", async () => {
    const repository = new InMemoryTestWidgetRepository();
    const a = makeTestWidget({ name: "same", organizationId: ORG_A });
    const b = makeTestWidget({ name: "same", organizationId: ORG_B });
    await repository.save(a);
    await repository.save(b);

    expect(repository.findByName(ORG_A, "same")).toEqual([a]);
    expect(repository.listAll(ORG_B)).toEqual([b]);
  });

  it("requires an organizationId in every lookup (ADR-0017)", async () => {
    const repository = new InMemoryTestWidgetRepository();

    await expect(repository.findById("", "id")).rejects.toBeInstanceOf(
      MissingOrganizationIdError
    );
    expect(() => repository.listAll("")).toThrow(MissingOrganizationIdError);
    expect(() =>
      repository.findByName(undefined as unknown as string, "x")
    ).toThrow("findByName needs an explicit organizationId");
  });
});
