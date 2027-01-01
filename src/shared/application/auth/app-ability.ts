import type { ForcedSubject, MongoAbility } from "@casl/ability";

/**
 * What a permission is checked against: the name of the subject (may the
 * member try?) or a plain object tagged by `subject()` (may they do it to this
 * one?). Names are open strings until the permission catalog exists (T8.01).
 */
export type AppSubject =
  | string
  | (Record<PropertyKey, unknown> & ForcedSubject<string>);

/**
 * Permissions of a member in the active organization. The controller takes it
 * from `@CurrentTenant()` and hands it to the use case, which decides with
 * `ability.can(action, subject("Invite", { ...plain values }))`: a check by
 * name only ignores the conditions of the rules.
 */
export type AppAbility = MongoAbility<[action: string, subject: AppSubject]>;
