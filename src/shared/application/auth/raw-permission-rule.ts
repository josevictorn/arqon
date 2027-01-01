/**
 * Permission rule of a member as plain JSON, the shape `tenancy` stores and
 * the cache keeps. `TenantAbilityFactory` turns it into a CASL rule, and drops
 * the whole rule if it has anything besides these fields, equality, `$in`,
 * `$lte` and `{{userId}}`.
 */
export interface RawPermissionRule {
  readonly action: string | readonly string[];
  readonly conditions?: Readonly<Record<string, unknown>>;
  readonly subject: string | readonly string[];
}
