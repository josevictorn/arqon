import { AsyncLocalStorage } from "node:async_hooks";
import { Injectable } from "@nestjs/common";
import {
  type RequestContext,
  RequestContextNotActiveError,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import type { LogAttributes } from "@/shared/application/logging/logger.port";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import type { EventActorMetadata } from "@/shared/core/events/integration-event";

/** Mutable store of one unit of work; never shared between two `run` calls. */
interface RequestContextStore {
  actor: EventActorMetadata;
  correlationId: string;
  /** Attributes of the canonical log line, set via `LogContextPort` (T3.08a). */
  logAttributes: Record<string, unknown>;
  tenantId: string | null;
}

/**
 * Live view of one unit of work, for a boundary that finishes outside its
 * async path (the Fastify `onResponse` hook of the canonical log): it sees
 * the tenant, actor and log attributes as they are at the end, not at capture.
 */
export interface RequestContextHandle {
  readonly current: () => RequestContext;
  readonly logAttributes: () => LogAttributes;
}

/** Workers, jobs and event deliveries. */
export const SYSTEM_ACTOR: EventActorMetadata = {
  actorId: null,
  actorType: "SYSTEM",
  ipAddress: null,
  userAgent: null,
};

const snapshotOf = ({
  actor,
  correlationId,
  tenantId,
}: RequestContextStore): RequestContext => ({ actor, correlationId, tenantId });

/**
 * `RequestContextPort` over the native `AsyncLocalStorage`. Always `run`,
 * never `enterWith`: it leaks the store to whatever runs next on the same
 * async path.
 */
@Injectable()
export class AlsRequestContext extends RequestContextPort {
  private readonly storage = new AsyncLocalStorage<RequestContextStore>();

  /**
   * Runs `fn` in a new context. `initial` is copied, so writes in this unit
   * of work never change it nor reach a concurrent one.
   */
  run<T>(initial: RequestContext, fn: () => T): T {
    return this.storage.run(
      {
        actor: { ...initial.actor },
        correlationId: initial.correlationId,
        logAttributes: {},
        tenantId: initial.tenantId,
      },
      fn
    );
  }

  /** Workers and jobs: `SYSTEM` actor, no tenant, new correlation id. */
  runAsSystem<T>(fn: () => T): T {
    return this.run(
      {
        actor: SYSTEM_ACTOR,
        correlationId: UniqueEntityID.create().toString(),
        tenantId: null,
      },
      fn
    );
  }

  current(): RequestContext | undefined {
    const store = this.storage.getStore();
    return store === undefined ? undefined : snapshotOf(store);
  }

  /**
   * Live handle to the current unit of work (see `RequestContextHandle`).
   * @throws RequestContextNotActiveError outside a unit of work.
   */
  handle(): RequestContextHandle {
    const store = this.require("handle");
    return {
      current: () => snapshotOf(store),
      logAttributes: () => ({ ...store.logAttributes }),
    };
  }

  /**
   * Merges `attributes` into the log attributes of the current unit of work.
   * Returns `false` (and does nothing) outside a unit of work.
   */
  mergeLogAttributes(attributes: LogAttributes): boolean {
    const store = this.storage.getStore();
    if (store === undefined) {
      return false;
    }
    Object.assign(store.logAttributes, attributes);
    return true;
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
    this.require("setActor").actor = { ...actor };
  }

  setTenant(organizationId: string): void {
    this.require("setTenant").tenantId = organizationId;
  }

  private require(operation: string): RequestContextStore {
    const store = this.storage.getStore();
    if (store === undefined) {
      throw new RequestContextNotActiveError(operation);
    }
    return store;
  }
}
