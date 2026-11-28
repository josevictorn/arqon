import type { EventActorMetadata } from "@/shared/core/events/integration-event";

export interface RequestContext {
  readonly actor: EventActorMetadata;
  readonly correlationId: string;
  readonly tenantId: string | null;
}

export class RequestContextNotActiveError extends Error {
  constructor(operation: string) {
    super(
      `RequestContext.${operation} called outside a unit of work: open one with AlsRequestContext.run() or runAsSystem()`
    );
    this.name = "RequestContextNotActiveError";
  }
}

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
