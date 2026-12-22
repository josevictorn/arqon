import {
  type RequestContext,
  RequestContextNotActiveError,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import type { EventActorMetadata } from "@/shared/core/events/integration-event";

/** Default actor of a fake context: an authenticated user. */
export const FAKE_USER_ACTOR: EventActorMetadata = {
  actorId: "0190a5d2-6f1e-7c3a-9b4d-2e8f1a6c3b7d",
  actorType: "USER",
  ipAddress: "203.0.113.7",
  userAgent: "vitest",
};

/**
 * `RequestContextPort` for unit tests (T3.11): one context the test controls,
 * no `AsyncLocalStorage`. Active by default; `FakeRequestContext.inactive()`
 * behaves as code running outside any unit of work.
 */
export class FakeRequestContext extends RequestContextPort {
  private context: RequestContext | undefined;

  constructor(overrides: Partial<RequestContext> = {}) {
    super();
    this.context = {
      actor: FAKE_USER_ACTOR,
      correlationId: UniqueEntityID.create().toString(),
      tenantId: null,
      ...overrides,
    };
  }

  /** No active context: `current()` is `undefined` and the rest throws. */
  static inactive(): FakeRequestContext {
    const fake = new FakeRequestContext();
    fake.context = undefined;
    return fake;
  }

  /** Test helper: replaces fields of (or starts) the context. */
  set(overrides: Partial<RequestContext>): void {
    const base = this.context ?? new FakeRequestContext().require("set");
    this.context = { ...base, ...overrides };
  }

  current(): RequestContext | undefined {
    return this.context === undefined ? undefined : { ...this.context };
  }

  get actor(): EventActorMetadata {
    return this.require("actor").actor;
  }

  get correlationId(): string {
    return this.require("correlationId").correlationId;
  }

  get tenantId(): string | null {
    return this.require("tenantId").tenantId;
  }

  setActor(actor: EventActorMetadata): void {
    this.context = { ...this.require("setActor"), actor: { ...actor } };
  }

  setTenant(organizationId: string): void {
    this.context = { ...this.require("setTenant"), tenantId: organizationId };
  }

  private require(operation: string): RequestContext {
    if (this.context === undefined) {
      throw new RequestContextNotActiveError(operation);
    }
    return this.context;
  }
}
