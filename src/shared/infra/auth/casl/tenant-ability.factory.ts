import { createMongoAbility, type RawRuleOf } from "@casl/ability";
import { Injectable } from "@nestjs/common";
import { z } from "zod";
import type { AppAbility } from "@/shared/application/auth/app-ability";
import type { MemberKey } from "@/shared/application/auth/member-authorization.port";
import type { RawPermissionRule } from "@/shared/application/auth/raw-permission-rule";
import { LogContextPort } from "@/shared/application/logging/log-context.port";

const USER_ID_PLACEHOLDER = "{{userId}}";
const BRACES = /\{\{|\}\}/u;
/** No `$or`, no dotted path: only an attribute of the subject. */
const ATTRIBUTE = /^[a-z]\w*$/iu;

const scalarSchema = z.union([
  z
    .string()
    .refine((value) => value === USER_ID_PLACEHOLDER || !BRACES.test(value)),
  z.number(),
  z.boolean(),
]);

const conditionSchema = z.union([
  scalarSchema,
  z.strictObject({ $in: z.array(scalarSchema) }),
  z.strictObject({ $lte: z.number() }),
]);

const namesSchema = z.union([
  z.string().min(1),
  z.array(z.string().min(1)).min(1),
]);

/**
 * The only rules that grant something: what `PermissionRule` (`tenancy`)
 * generates. Strict, because ignoring a part of a rule would widen it: without
 * its `inverted`, a prohibition becomes a permission.
 */
const ruleSchema = z.strictObject({
  action: namesSchema,
  conditions: z
    .custom<Record<string, unknown>>(
      (value) =>
        typeof value === "object" &&
        value !== null &&
        Object.keys(value).every((key) => ATTRIBUTE.test(key))
    )
    .pipe(z.record(z.string(), conditionSchema))
    .optional(),
  subject: namesSchema,
});

type Scalar = z.infer<typeof scalarSchema>;
type Condition = z.infer<typeof conditionSchema>;

export interface MemberRules extends MemberKey {
  /** Union of the rules of every role of the member. */
  readonly rawRules: readonly RawPermissionRule[];
}

const interpolate = (value: Scalar, userId: string): Scalar =>
  value === USER_ID_PLACEHOLDER ? userId : value;

const hydrateCondition = (condition: Condition, userId: string): unknown => {
  if (typeof condition !== "object") {
    return interpolate(condition, userId);
  }
  if ("$in" in condition) {
    return { $in: condition.$in.map((value) => interpolate(value, userId)) };
  }
  // To CASL, what is not a number is `<=` any number. The lower bound stops
  // `undefined`, NaN and text; `null` passes it, so it needs its own operator.
  return { ...condition, $gte: Number.NEGATIVE_INFINITY, $ne: null };
};

/**
 * Turns the stored rules of a member into a CASL ability (T5.06c, `tenancy`
 * INV-05). Every rule is tied to the active organization, whatever it says,
 * and a rule out of the known format is dropped whole: it grants nothing.
 */
@Injectable()
export class TenantAbilityFactory {
  constructor(private readonly logContext: LogContextPort) {}

  createForMember({
    organizationId,
    rawRules,
    userId,
  }: MemberRules): AppAbility {
    const rules: RawRuleOf<AppAbility>[] = [];
    for (const rawRule of rawRules) {
      const { data: rule, success } = ruleSchema.safeParse(rawRule);
      if (success) {
        const conditions = Object.entries(rule.conditions ?? {}).map(
          ([attribute, condition]) => [
            attribute,
            hydrateCondition(condition, userId),
          ]
        );
        rules.push({
          action: rule.action,
          // The organization comes last, so no rule can replace it.
          conditions: { ...Object.fromEntries(conditions), organizationId },
          subject: rule.subject,
        });
      }
    }

    const droppedPermissionRules = rawRules.length - rules.length;
    if (droppedPermissionRules > 0) {
      this.logContext.set({ droppedPermissionRules });
    }
    return createMongoAbility<AppAbility>(rules);
  }
}
