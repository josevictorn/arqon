import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RawPermissionRule } from "@/shared/application/auth/raw-permission-rule";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import {
  NotAllowedError,
  ResourceNotFoundError,
} from "@/shared/core/errors/common-errors";
import { TenantAbilityFactory } from "@/shared/infra/auth/casl/tenant-ability.factory";
import {
  ExampleCancelInviteCommand,
  ExampleInvite,
  type ExampleInviteProps,
} from "./cancel-invite.command";

describe("ExampleCancelInviteCommand (second level of authorization)", () => {
  const factory = new TenantAbilityFactory({ set: vi.fn() });
  let organizationId: UniqueEntityID;
  let userId: UniqueEntityID;

  const cancel = async (
    conditions: RawPermissionRule["conditions"],
    props: Partial<ExampleInviteProps> = {}
  ) => {
    const invite = ExampleInvite.create({
      amountCents: 500,
      createdById: userId,
      organizationId,
      status: "PENDING",
      ...props,
    });
    const command = new ExampleCancelInviteCommand({
      findById: () => Promise.resolve(invite),
    });
    const ability = factory.createForMember({
      organizationId: organizationId.toString(),
      rawRules: [
        {
          action: "delete",
          subject: "Invite",
          ...(conditions && { conditions }),
        },
      ],
      userId: userId.toString(),
    });
    // The first level lets all of them try.
    expect(ability.can("delete", "Invite")).toBe(true);

    const result = await command.execute({
      ability,
      inviteId: invite.id.toString(),
      organizationId: organizationId.toString(),
    });
    return { invite, result };
  };

  beforeEach(() => {
    organizationId = UniqueEntityID.create();
    userId = UniqueEntityID.create();
  });

  it.each<[string, RawPermissionRule["conditions"]]>([
    ["no condition", undefined],
    ["createdById", { createdById: "{{userId}}" }],
    ["$lte", { amountCents: { $lte: 500 } }],
    ["$in", { status: { $in: ["PENDING"] } }],
  ])("cancels an invite that meets %s", async (_case, conditions) => {
    const { invite, result } = await cancel(conditions);

    expect(result.isRight()).toBe(true);
    expect(invite.status).toBe("CANCELED");
  });

  it.each<
    [string, RawPermissionRule["conditions"], Partial<ExampleInviteProps>]
  >([
    [
      "createdById",
      { createdById: "{{userId}}" },
      { createdById: UniqueEntityID.create() },
    ],
    ["$lte", { amountCents: { $lte: 500 } }, { amountCents: 501 }],
    ["$in", { status: { $in: ["PENDING"] } }, { status: "ACCEPTED" }],
    [
      "the organization",
      undefined,
      { organizationId: UniqueEntityID.create() },
    ],
  ])(
    "refuses an invite that does not meet %s",
    async (_case, conditions, props) => {
      const { invite, result } = await cancel(conditions, props);

      expect(result.isLeft()).toBe(true);
      expect(result.value).toBeInstanceOf(NotAllowedError);
      expect(invite.status).not.toBe("CANCELED");
    }
  );

  it("tells when the invite does not exist", async () => {
    const command = new ExampleCancelInviteCommand({
      findById: () => Promise.resolve(null),
    });

    const result = await command.execute({
      ability: factory.createForMember({
        organizationId: organizationId.toString(),
        rawRules: [],
        userId: userId.toString(),
      }),
      inviteId: UniqueEntityID.create().toString(),
      organizationId: organizationId.toString(),
    });

    expect(result.value).toBeInstanceOf(ResourceNotFoundError);
  });
});
