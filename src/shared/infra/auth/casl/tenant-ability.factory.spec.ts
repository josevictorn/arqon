import { subject } from "@casl/ability";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppAbility } from "@/shared/application/auth/app-ability";
import type { RawPermissionRule } from "@/shared/application/auth/raw-permission-rule";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { TenantAbilityFactory } from "./tenant-ability.factory";

const MANAGE_ALL: RawPermissionRule = { action: "manage", subject: "all" };

describe("TenantAbilityFactory", () => {
  const logContext = { set: vi.fn() };
  const factory = new TenantAbilityFactory(logContext);
  let organizationId: string;
  let userId: string;

  const abilityOf = (...rawRules: RawPermissionRule[]): AppAbility =>
    factory.createForMember({ organizationId, rawRules, userId });

  /** What came from the JSON of the store, whatever its type says. */
  const storedRule = (rule: unknown) => rule as RawPermissionRule;

  const invoice = (attributes: Record<string, unknown> = {}) =>
    subject("Invoice", { organizationId, ...attributes });

  beforeEach(() => {
    logContext.set.mockClear();
    organizationId = fakeUuidV7();
    userId = fakeUuidV7();
  });

  it("with manage all, allows everything here and nothing elsewhere", () => {
    const ability = abilityOf(MANAGE_ALL);

    for (const action of ["create", "read", "update", "delete", "manage"]) {
      expect(ability.can(action, "Invoice")).toBe(true);
      expect(ability.can(action, invoice())).toBe(true);
      expect(
        ability.can(action, invoice({ organizationId: fakeUuidV7() }))
      ).toBe(false);
      expect(ability.can(action, subject("Invoice", {}))).toBe(false);
    }
    expect(logContext.set).not.toHaveBeenCalled();
  });

  it("allows nothing without rules", () => {
    expect(abilityOf().can("read", "Invoice")).toBe(false);
  });

  it("reaches the organization itself when its id is the organizationId", () => {
    const ability = abilityOf(MANAGE_ALL);
    const organization = (id: string) =>
      subject("Organization", { id, organizationId: id });

    expect(ability.can("update", organization(organizationId))).toBe(true);
    expect(ability.can("update", organization(fakeUuidV7()))).toBe(false);
  });

  it("replaces the organizationId a rule brings", () => {
    const other = fakeUuidV7();

    for (const condition of [other, { $in: [other, organizationId] }]) {
      const ability = abilityOf({
        ...MANAGE_ALL,
        conditions: { organizationId: condition },
      });

      expect(ability.can("read", invoice())).toBe(true);
      expect(ability.can("read", invoice({ organizationId: other }))).toBe(
        false
      );
    }
  });

  it("replaces {{userId}}, also inside a list", () => {
    const friend = fakeUuidV7();

    for (const [condition, friendAllowed] of [
      ["{{userId}}", false],
      [{ $in: [friend, "{{userId}}"] }, true],
    ] as const) {
      const ability = abilityOf({
        action: "read",
        conditions: { createdById: condition },
        subject: "Invoice",
      });
      const canRead = (createdById: string) =>
        ability.can("read", invoice({ createdById }));

      expect(canRead(userId)).toBe(true);
      expect(canRead(friend)).toBe(friendAllowed);
      expect(canRead(fakeUuidV7())).toBe(false);
      expect(canRead("{{userId}}")).toBe(false);
    }
  });

  it("joins every condition of a rule, and any rule is enough", () => {
    const ability = abilityOf(
      {
        action: ["update"],
        conditions: { amountCents: { $lte: 500 }, status: { $in: ["DRAFT"] } },
        subject: ["Invoice"],
      },
      { action: "update", conditions: { urgent: true }, subject: "Invoice" }
    );
    const canUpdate = (attributes: Record<string, unknown>) =>
      ability.can("update", invoice(attributes));

    expect(canUpdate({ amountCents: 500, status: "DRAFT" })).toBe(true);
    expect(canUpdate({ amountCents: 501, status: "DRAFT" })).toBe(false);
    expect(canUpdate({ amountCents: 500, status: "PAID" })).toBe(false);
    expect(canUpdate({ amountCents: 501, urgent: true })).toBe(true);
  });

  it.each([
    ["missing", {}],
    ["null", { amountCents: null }],
    ["undefined", { amountCents: undefined }],
    ["NaN", { amountCents: Number.NaN }],
    ["text", { amountCents: "free" }],
  ])("denies a $lte when the attribute is %s", (_case, attributes) => {
    const ability = abilityOf({
      action: "update",
      conditions: { amountCents: { $lte: 500 } },
      subject: "Invoice",
    });

    expect(ability.can("update", invoice(attributes))).toBe(false);
  });

  it.each<[string, unknown]>([
    ["an unknown placeholder", { conditions: { createdById: "{{teamId}}" } }],
    [
      "an unknown placeholder in a list",
      { conditions: { createdById: { $in: ["{{userId}}", "{{teamId}}"] } } },
    ],
    [
      "a placeholder inside a text",
      { conditions: { createdById: "x-{{userId}}" } },
    ],
    ["an unknown operator", { conditions: { amountCents: { $gt: 1 } } }],
    [
      "an extra operator",
      { conditions: { amountCents: { $in: [1], $lte: 1 } } },
    ],
    ["a logical operator", { conditions: { $or: "x" } }],
    ["a null value", { conditions: { createdById: null } }],
    ["a nested path", { conditions: { "owner.id": "x" } }],
    ["a list as conditions", { conditions: ["x"] }],
    ["null conditions", { conditions: null }],
    [
      "a __proto__ condition",
      { conditions: JSON.parse('{"__proto__":"{{userId}}"}') },
    ],
    ["inverted", { inverted: true }],
    ["fields", { fields: ["status"] }],
    ["no action", { action: [] }],
    ["no subject", { subject: undefined }],
  ])("drops the whole rule with %s", (_case, part) => {
    const ability = abilityOf(
      storedRule({ ...MANAGE_ALL, ...(part as object) }),
      { action: "read", subject: "Role" }
    );

    expect(ability.rules).toHaveLength(1);
    expect(ability.can("read", "Invoice")).toBe(false);
    expect(ability.can("read", "Role")).toBe(true);
    expect(logContext.set).toHaveBeenCalledWith({ droppedPermissionRules: 1 });
  });
});
