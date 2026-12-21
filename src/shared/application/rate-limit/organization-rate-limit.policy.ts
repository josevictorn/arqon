/**
 * How many requests per minute an organization may make, all routes together
 * (T3.09). The default binding reads `RATE_LIMIT_ORG_DEFAULT_RPM`; billing
 * replaces it with the plan's `rate_limit_rpm` (`BillingFacade`, T7.07).
 * Called on every request of a tenant: implementations answer from a cache.
 */
export abstract class OrganizationRateLimitPolicy {
  /** Positive integer: the limit of a 1-minute window. */
  abstract getRpm(organizationId: string): Promise<number>;
}
