import type { EventActorMetadata } from "@/shared/core/events/integration-event";

/**
 * Who and what the current unit of work (HTTP request, event delivery, job)
 * runs for. Only source of `correlationId`, `tenantId` and `actor` for the
 * Integration Event envelope (ADR-0019) and the canonical log (ADR-0013).
 */
export interface RequestContext {
  readonly actor: EventActorMetadata;
  readonly correlationId: string;
  /** Active organization; `null` until a guard resolves it (ADR-0016). */
  readonly tenantId: string | null;
}

/**
 * Programming error: the context was used outside a unit of work. Not a
 * `DomainError` (ADR-0026): no business flow expects it.
 */
export class RequestContextNotActiveError extends Error {
  constructor(operation: string) {
    super(
      `RequestContext.${operation} called outside a unit of work: open one with AlsRequestContext.run() or runAsSystem()`
    );
    this.name = "RequestContextNotActiveError";
  }
}

/**
 * Read port for use cases and infra. Only boundaries write: the HTTP hook
 * opens the context and the guards of T5.06 call `setTenant` / `setActor`.
 * The tenant never comes from the body or the JWT (ADR-0016).
 */
export abstract class RequestContextPort {
  /** The current context, or `undefined` outside any unit of work. */
  abstract current(): RequestContext | undefined;

  /** @throws RequestContextNotActiveError outside a unit of work. */
  abstract get actor(): EventActorMetadata;

  /** @throws RequestContextNotActiveError outside a unit of work. */
  abstract get correlationId(): string;

  /** @throws RequestContextNotActiveError outside a unit of work. */
  abstract get tenantId(): string | null;

  /**
   * Replaces the actor of the current unit of work only.
   * @throws RequestContextNotActiveError outside a unit of work.
   */
  abstract setActor(actor: EventActorMetadata): void;

  /**
   * Sets the active organization of the current unit of work only.
   * @throws RequestContextNotActiveError outside a unit of work.
   */
  abstract setTenant(organizationId: string): void;
}
