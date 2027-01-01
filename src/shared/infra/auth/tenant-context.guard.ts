import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { FastifyRequest } from "fastify";
import { InvalidOrganizationContextError } from "@/shared/application/auth/invalid-organization-context.error";
import {
  type MemberAuthorizationContext,
  MemberAuthorizationPort,
  type MemberKey,
  memberAuthorizationCacheKey,
} from "@/shared/application/auth/member-authorization.port";
import { MfaRequiredByOrganizationError } from "@/shared/application/auth/mfa-required-by-organization.error";
import { NotAMemberOfOrganizationError } from "@/shared/application/auth/not-a-member-of-organization.error";
import { RequestContextPort } from "@/shared/application/context/request-context.port";
import { CacheGateway } from "@/shared/application/gateways/cache.gateway";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import type { DomainError } from "@/shared/core/errors/domain-error";
import { type Either, left, right } from "@/shared/core/logic/either";
import { unwrapOrThrow } from "@/shared/infra/http/errors/unwrap-or-throw";
import { ORGANIZATION_HEADER } from "@/shared/infra/http/openapi/build-openapi-document";
import { TenantAbilityFactory } from "./casl/tenant-ability.factory";
import { setCurrentTenant } from "./current-tenant.decorator";
import { currentUserOf } from "./current-user.decorator";
import { isPublicRoute } from "./public.decorator";

export const MEMBER_AUTHORIZATION_TTL_SECONDS = 3600;

type OrganizationRequest = FastifyRequest<{
  Params: { orgId?: string; organizationId?: string };
}>;

/**
 * Every organization the request names, in lower case: a UUID is case
 * insensitive, but the cache key and the RLS policy compare text.
 */
const organizationIdsOf = ({
  headers,
  params,
}: OrganizationRequest): string[] => [
  ...new Set(
    [
      params.orgId,
      params.organizationId,
      headers[ORGANIZATION_HEADER.toLowerCase()],
    ]
      .filter((id) => id !== undefined)
      .map((id) => String(id).toLowerCase())
  ),
];

/** The single organization of the request, or `null` when it names none. */
const resolveOrganizationId = (
  request: OrganizationRequest
): Either<InvalidOrganizationContextError, string | null> => {
  const [organizationId, ...others] = organizationIdsOf(request);
  if (organizationId === undefined) {
    return right(null);
  }
  if (others.length > 0 || UniqueEntityID.parse(organizationId).isLeft()) {
    return left(new InvalidOrganizationContextError());
  }
  return right(organizationId);
};

/**
 * Second global guard (T5.06b, ADR-0016, ADR-0042): a request that names an
 * organization only goes on if the user is a member of it and meets its MFA
 * policy. Only then does the tenant reach the `RequestContext` (logs, events,
 * RLS, rate limit) and `@CurrentTenant()`. Without an organization, the
 * request goes on without a tenant. An error of the cache or of the port goes
 * up as a `500`: it never lets the request through.
 */
@Injectable()
export class TenantContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cache: CacheGateway,
    private readonly members: MemberAuthorizationPort,
    private readonly requestContext: RequestContextPort,
    private readonly abilities: TenantAbilityFactory
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (
      context.getType() !== "http" ||
      isPublicRoute(this.reflector, context)
    ) {
      return true;
    }
    const request = context.switchToHttp().getRequest<OrganizationRequest>();
    const organizationId = unwrapOrThrow(resolveOrganizationId(request));
    if (organizationId === null) {
      return true;
    }

    const { mfa, userId } = currentUserOf(undefined, context);
    const member = await this.authorizationOf({ organizationId, userId });
    if (!member.isMember) {
      return this.deny(new NotAMemberOfOrganizationError());
    }
    if (member.requireMfa && !mfa) {
      return this.deny(new MfaRequiredByOrganizationError());
    }

    const ability = this.abilities.createForMember({
      organizationId,
      rawRules: member.rawRules,
      userId,
    });
    this.requestContext.setTenant(organizationId);
    setCurrentTenant(request, { ability, organizationId });
    return true;
  }

  /** Non-members are not cached: an accepted invite must work at once. */
  private async authorizationOf(
    key: MemberKey
  ): Promise<MemberAuthorizationContext> {
    const cacheKey = memberAuthorizationCacheKey(key);
    const cached = await this.cache.get<MemberAuthorizationContext>(cacheKey);
    if (cached !== null) {
      return cached;
    }
    const member = await this.members.getContext(key);
    if (member.isMember) {
      await this.cache.set(cacheKey, member, {
        ttlSeconds: MEMBER_AUTHORIZATION_TTL_SECONDS,
      });
    }
    return member;
  }

  private deny(error: DomainError): never {
    return unwrapOrThrow<never>(left(error));
  }
}
