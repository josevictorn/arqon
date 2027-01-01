/**
 * Permission rule of a member as plain JSON, the shape `tenancy` stores and
 * the cache keeps. T5.06c turns it into a CASL rule.
 */
export interface RawPermissionRule {
  readonly action: string | readonly string[];
  readonly conditions?: Readonly<Record<string, unknown>>;
  readonly subject: string | readonly string[];
}
