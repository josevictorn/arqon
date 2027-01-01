import { subject } from "@casl/ability";
import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memberAuthorizationCacheKey } from "@/shared/application/auth/member-authorization.port";
import { DomainErrorHttpException } from "@/shared/infra/http/errors/domain-error-http.exception";
import { fakeUuidV7 } from "@/test/factories/fake-ids";
import { FakeCacheGateway } from "@/test/fakes/fake-cache-gateway";
import { ManualClock } from "@/test/fakes/fake-clock";
import { FakeMemberAuthorization } from "@/test/fakes/fake-member-authorization";
import { FakeRequestContext } from "@/test/fakes/fake-request-context";
import { TenantAbilityFactory } from "./casl/tenant-ability.factory";
import { currentTenantOf } from "./current-tenant.decorator";
import { setAuthenticatedUser } from "./current-user.decorator";
import { Public } from "./public.decorator";
import {
  MEMBER_AUTHORIZATION_TTL_SECONDS,
  TenantContextGuard,
} from "./tenant-context.guard";

const UUID_V4 = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

class TenantController {
  locked(): void {
    /* only its metadata matters */
  }

  @Public()
  open(): void {
    /* only its metadata matters */
  }
}

interface RequestOptions {
  readonly handler?: () => void;
  readonly header?: string;
  readonly mfa?: boolean;
  readonly params?: { orgId?: string; organizationId?: string };
  readonly type?: string;
}

const denial = (code: string, httpStatus: number) => ({ code, httpStatus });
const INVALID = denial("TENANCY.INVALID_ORGANIZATION_CONTEXT", 400);
const NOT_A_MEMBER = denial("TENANCY.NOT_A_MEMBER_OF_ORGANIZATION", 403);
const MFA_REQUIRED = denial("TENANCY.MFA_REQUIRED_BY_ORGANIZATION", 403);

describe("TenantContextGuard", () => {
  let organizationId: string;
  let userId: string;
  let clock: ManualClock;
  let cache: FakeCacheGateway;
  let members: FakeMemberAuthorization;
  let requestContext: FakeRequestContext;
  let guard: TenantContextGuard;

  const contextOf = ({
    handler = TenantController.prototype.locked,
    header,
    mfa = false,
    params = {},
    type = "http",
  }: RequestOptions = {}): ExecutionContext => {
    const request = {
      headers: header === undefined ? {} : { "x-organization-id": header },
      params,
    };
    setAuthenticatedUser(request, { mfa, sessionId: fakeUuidV7(), userId });
    return {
      getClass: () => TenantController,
      getHandler: () => handler,
      getType: () => type,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  };

  const expectDenied = async (
    options: RequestOptions,
    expected: ReturnType<typeof denial>
  ) => {
    const context = contextOf(options);
    const error = await guard.canActivate(context).then(
      () => undefined,
      (reason: unknown) => reason
    );
    expect(error).toBeInstanceOf(DomainErrorHttpException);
    expect((error as DomainErrorHttpException).domainError).toMatchObject(
      expected
    );
    expect(requestContext.tenantId).toBeNull();
    expect(() => currentTenantOf(undefined, context)).toThrow(
      "@CurrentTenant()"
    );
  };

  beforeEach(() => {
    organizationId = fakeUuidV7();
    userId = fakeUuidV7();
    clock = new ManualClock();
    cache = new FakeCacheGateway(clock.now);
    members = new FakeMemberAuthorization();
    members.addMember({ organizationId, userId });
    requestContext = new FakeRequestContext();
    guard = new TenantContextGuard(
      new Reflector(),
      cache,
      members,
      requestContext,
      new TenantAbilityFactory({ set: vi.fn() })
    );
  });

  it.each<[string, (id: string) => RequestOptions]>([
    [":orgId", (id) => ({ params: { orgId: id } })],
    [":organizationId", (id) => ({ params: { organizationId: id } })],
    ["the header", (id) => ({ header: id })],
    ["equal route and header", (id) => ({ header: id, params: { orgId: id } })],
    ["an upper case id", (id) => ({ header: id.toUpperCase() })],
    [
      "route and header that differ only in case",
      (id) => ({ header: id.toUpperCase(), params: { orgId: id } }),
    ],
  ])("sets the tenant from %s", async (_case, optionsOf) => {
    const context = contextOf(optionsOf(organizationId));

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(requestContext.tenantId).toBe(organizationId);
    expect(currentTenantOf(undefined, context)).toMatchObject({
      organizationId,
    });
    // One lower case key, or a revocation would miss the upper case one.
    expect(cache.keys()).toEqual([
      `permissions:org:${organizationId}:user:${userId}`,
    ]);
  });

  it("gives the ability of the member, on a cache miss and on a hit", async () => {
    members.addMember({
      organizationId,
      rawRules: [
        {
          action: "delete",
          conditions: { createdById: "{{userId}}" },
          subject: "Invite",
        },
      ],
      userId,
    });

    const expectAbility = async () => {
      const context = contextOf({ header: organizationId });
      await guard.canActivate(context);
      const { ability } = currentTenantOf(undefined, context);
      const invite = { createdById: userId, organizationId };

      expect(ability.can("delete", subject("Invite", { ...invite }))).toBe(
        true
      );
      expect(
        ability.can(
          "delete",
          subject("Invite", { ...invite, createdById: fakeUuidV7() })
        )
      ).toBe(false);
      expect(ability.can("read", "Invite")).toBe(false);
    };

    await expectAbility();
    await expectAbility();
    expect(members.calls).toHaveLength(1);
  });

  it("denies different ids, even when the user is a member of both", async () => {
    const other = fakeUuidV7();
    members.addMember({ organizationId: other, userId });

    await expectDenied(
      { header: other, params: { orgId: organizationId } },
      INVALID
    );
    await expectDenied(
      { params: { organizationId: other, orgId: organizationId } },
      INVALID
    );
    expect(members.calls).toEqual([]);
  });

  it.each([
    ["empty", ""],
    ["malformed", "acme"],
    ["a UUIDv4", UUID_V4],
  ])("denies an id that is %s", async (_case, id) => {
    await expectDenied({ header: id }, INVALID);
    await expectDenied({ params: { orgId: id } }, INVALID);
    expect(members.calls).toEqual([]);
  });

  it("lets a request without organization through, without a tenant", async () => {
    const context = contextOf();

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(requestContext.tenantId).toBeNull();
    expect(() => currentTenantOf(undefined, context)).toThrow(
      "@CurrentTenant() or @CheckPolicies() on TenantController.locked"
    );
  });

  it("denies a non-member, and accepts them right after they join", async () => {
    members.removeMember({ organizationId, userId });
    await expectDenied({ header: organizationId }, NOT_A_MEMBER);
    expect(cache.keys()).toEqual([]);

    members.addMember({ organizationId, userId });

    await expect(
      guard.canActivate(contextOf({ header: organizationId }))
    ).resolves.toBe(true);
  });

  it("applies the MFA policy on a cache miss and on a hit", async () => {
    members.addMember({ organizationId, requireMfa: true, userId });

    await expectDenied({ header: organizationId }, MFA_REQUIRED);
    await expectDenied({ header: organizationId }, MFA_REQUIRED);
    await expect(
      guard.canActivate(contextOf({ header: organizationId, mfa: true }))
    ).resolves.toBe(true);

    expect(members.calls).toHaveLength(1);
  });

  it("does not tell a non-member that the organization requires MFA", async () => {
    vi.spyOn(members, "getContext").mockResolvedValue({
      isMember: false,
      isSystemOwner: false,
      rawRules: [],
      requireMfa: true,
    });

    await expectDenied({ header: organizationId }, NOT_A_MEMBER);
  });

  it("asks the port again after one hour or once the key is deleted", async () => {
    const access = () =>
      guard.canActivate(contextOf({ header: organizationId }));

    await access();
    await access();
    expect(members.calls).toEqual([{ organizationId, userId }]);

    clock.advance(MEMBER_AUTHORIZATION_TTL_SECONDS * 1000);
    await access();
    expect(members.calls).toHaveLength(2);

    await cache.delete(memberAuthorizationCacheKey({ organizationId, userId }));
    await access();
    expect(members.calls).toHaveLength(3);
  });

  it.each([
    ["cache read", () => vi.spyOn(cache, "get")],
    ["port", () => vi.spyOn(members, "getContext")],
    ["cache write", () => vi.spyOn(cache, "set")],
  ])("fails without a tenant when the %s fails", async (_case, spy) => {
    const outage = new Error("store is down");
    spy().mockRejectedValue(outage);

    await expect(
      guard.canActivate(contextOf({ header: organizationId }))
    ).rejects.toBe(outage);
    expect(requestContext.tenantId).toBeNull();
  });

  it.each<[string, RequestOptions]>([
    ["a @Public() route", { handler: TenantController.prototype.open }],
    ["what is not HTTP", { type: "rpc" }],
  ])("ignores %s, even with an organization", async (_case, options) => {
    await expect(
      guard.canActivate(contextOf({ ...options, header: organizationId }))
    ).resolves.toBe(true);

    expect(requestContext.tenantId).toBeNull();
    expect(members.calls).toEqual([]);
  });
});
