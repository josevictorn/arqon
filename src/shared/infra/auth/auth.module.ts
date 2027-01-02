import {
  type DynamicModule,
  Module,
  type ModuleMetadata,
  type Type,
} from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { CryptographyModule } from "@/integrations/cryptography/cryptography.module";
import { MemberAuthorizationPort } from "@/shared/application/auth/member-authorization.port";
import { RateLimitStorageModule } from "@/shared/infra/http/rate-limit/rate-limit-storage.module";
import { TenantAbilityFactory } from "./casl/tenant-ability.factory";
import { DenyMemberAuthorization } from "./deny-member-authorization";
import { JwtAuthGuard } from "./jwt-auth.guard";
import { MemberAuthorizationCache } from "./member-authorization.cache";
import { MemberLookupLimiter } from "./member-lookup.limiter";
import { SessionRevocationModule } from "./session-revocation.module";
import { TenantContextGuard } from "./tenant-context.guard";

export interface AuthModuleOptions {
  /** Modules that export what `memberAuthorization` injects. */
  readonly imports?: NonNullable<ModuleMetadata["imports"]>;
  /** Who knows the memberships; by default, nobody is a member. */
  readonly memberAuthorization?: Type<MemberAuthorizationPort>;
}

/**
 * Authentication and active tenant of the API (T5.06a, T5.06b, ADR-0042):
 * `JwtAuthGuard` and then `TenantContextGuard` as global guards. Nest runs
 * them in the order of `providers`, and modules in the order they are
 * imported, so this one must come before `RateLimitModule`, which counts by
 * user and organization. Not in the worker, whose only routes are probes.
 * Only `AppModule` imports it: each `register()` adds the guards again. To
 * revoke a session, import `SessionRevocationModule`; to invalidate cached
 * permissions, `PermissionCacheInvalidationModule`.
 * Needs `EnvModule`, `RequestContextModule`, `LoggingModule` and `RedisModule`.
 */
@Module({})
export class AuthModule {
  static register({
    imports = [],
    memberAuthorization = DenyMemberAuthorization,
  }: AuthModuleOptions = {}): DynamicModule {
    return {
      imports: [
        CryptographyModule,
        RateLimitStorageModule,
        SessionRevocationModule,
        ...imports,
      ],
      module: AuthModule,
      providers: [
        // The order matters: the tenant is checked against the logged-in user.
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: APP_GUARD, useClass: TenantContextGuard },
        { provide: MemberAuthorizationPort, useClass: memberAuthorization },
        MemberAuthorizationCache,
        MemberLookupLimiter,
        TenantAbilityFactory,
      ],
    };
  }
}
