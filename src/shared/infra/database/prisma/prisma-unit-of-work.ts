import { AsyncLocalStorage } from "node:async_hooks";
import { Injectable } from "@nestjs/common";
import type { z } from "zod";
import {
  type RequestContext,
  RequestContextNotActiveError,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import {
  DomainEventDispatchLimitError,
  type IntegrationEventInput,
  UnitOfWork,
  UnitOfWorkNotActiveError,
  UnitOfWorkRollbackOnlyError,
} from "@/shared/application/unit-of-work";
import type { IntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import type { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import { ConcurrencyError } from "@/shared/core/errors/common-errors";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import type { EventName } from "@/shared/core/events/event-name";
import { type Either, type Left, left } from "@/shared/core/logic/either";
import { OptimisticLockException } from "../optimistic-lock.exception";
import { buildOutboxEvent } from "./build-outbox-event";
import type { Prisma } from "./generated/client";
import { PrismaService } from "./prisma.service";

/** Re-dispatch rounds before a handler cycle is reported (ADR-0025, item 3). */
export const MAX_DISPATCH_ROUNDS = 10;

/** Channel listened to by the `OutboxRelayWorker` (ADR-0007). */
const OUTBOX_CHANNEL = "outbox_new_event";

/** State of one outermost `execute`, shared by its nested calls and handlers. */
interface UnitOfWorkScope {
  readonly aggregates: Set<AggregateRoot<unknown>>;
  readonly context: RequestContext;
  readonly outbox: Prisma.OutboxEventCreateManyInput[];
  rollbackOnly: boolean;
}

/** Carries a `Left` out of `$transaction` so that Prisma rolls back. */
class LeftRollback {
  readonly result: Left<unknown, unknown>;

  constructor(result: Left<unknown, unknown>) {
    this.result = result;
  }
}

/**
 * `UnitOfWork` over a Prisma interactive transaction (ADR-0009, ADR-0030).
 *
 * Fixed order inside the transaction: `set_config` (tenant) → `work` →
 * Domain Event re-dispatch loop → Outbox → `pg_notify` → commit. Changing it
 * breaks ADR-0017 (handlers must see the tenant) or ADR-0007.
 */
@Injectable()
export class PrismaUnitOfWork extends UnitOfWork {
  private readonly scopes = new AsyncLocalStorage<UnitOfWorkScope>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatcher: DomainEventDispatcher,
    private readonly requestContext: RequestContextPort
  ) {
    super();
  }

  async execute<L, R>(
    work: () => Promise<Either<L, R>>
  ): Promise<Either<L | ConcurrencyError, R>> {
    const outer = this.scopes.getStore();
    if (outer !== undefined) {
      return this.executeNested(outer, work);
    }

    const context = this.requestContext.current();
    if (context === undefined) {
      throw new RequestContextNotActiveError("execute (UnitOfWork)");
    }

    try {
      return await this.prisma.rootClient.$transaction((tx) => {
        const scope: UnitOfWorkScope = {
          aggregates: new Set(),
          context,
          outbox: [],
          rollbackOnly: false,
        };
        return this.prisma.runInTransaction(tx, () =>
          this.scopes.run(scope, () => this.runOutermost(tx, scope, work))
        );
      });
    } catch (error) {
      if (error instanceof LeftRollback) {
        return error.result as Left<L, R>;
      }
      if (error instanceof OptimisticLockException) {
        return left(new ConcurrencyError(error.resource, error.id));
      }
      throw error;
    }
  }

  track(aggregate: AggregateRoot<unknown>): void {
    this.requireScope("track").aggregates.add(aggregate);
  }

  addIntegrationEvent<TName extends EventName, TPayload extends z.ZodObject>(
    contract: IntegrationEventContract<TName, TPayload>,
    event: IntegrationEventInput<TPayload>
  ): void {
    const scope = this.requireScope("addIntegrationEvent");
    // Actor/tenant may change during the request (guards): read them now.
    const context = this.requestContext.current() ?? scope.context;
    scope.outbox.push(buildOutboxEvent(contract, event, context));
  }

  private async runOutermost<L, R>(
    tx: Prisma.TransactionClient,
    scope: UnitOfWorkScope,
    work: () => Promise<Either<L, R>>
  ): Promise<Either<L, R>> {
    await this.applyTenant(tx, scope.context);

    const result = await work();
    if (result.isLeft()) {
      throw new LeftRollback(result);
    }

    await this.dispatchDomainEvents(scope);

    if (scope.outbox.length > 0) {
      await tx.outboxEvent.createMany({ data: scope.outbox });
      // Delivered by PostgreSQL only after COMMIT, never on rollback.
      await tx.$executeRaw`SELECT pg_notify(${OUTBOX_CHANNEL}, '')`;
    }

    if (scope.rollbackOnly) {
      throw new UnitOfWorkRollbackOnlyError();
    }
    return result;
  }

  private async executeNested<L, R>(
    scope: UnitOfWorkScope,
    work: () => Promise<Either<L, R>>
  ): Promise<Either<L, R>> {
    try {
      const result = await work();
      if (result.isLeft()) {
        scope.rollbackOnly = true;
      }
      return result;
    } catch (error) {
      scope.rollbackOnly = true;
      throw error;
    }
  }

  /** `is_local = true`: the tenant never outlives the transaction (ADR-0017, rule 3). */
  private async applyTenant(
    tx: Prisma.TransactionClient,
    context: RequestContext
  ): Promise<void> {
    // `SYSTEM_BYPASS` is the value the ADR-0017 policy lets through (workers).
    const tenant =
      context.actor.actorType === "SYSTEM" ? "SYSTEM_BYPASS" : context.tenantId;
    if (tenant === null) {
      return; // No tenant: the RLS policy denies by default.
    }
    await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenant}, true)`;
  }

  /** Handlers may raise events on tracked aggregates: dispatch until none is left. */
  private async dispatchDomainEvents(scope: UnitOfWorkScope): Promise<void> {
    for (let round = 0; round < MAX_DISPATCH_ROUNDS; round += 1) {
      const pending = [...scope.aggregates].filter(
        (aggregate) => aggregate.domainEvents.length > 0
      );
      if (pending.length === 0) {
        return;
      }
      for (const aggregate of pending) {
        // biome-ignore lint/performance/noAwaitInLoops: handlers run one at a time, in order, inside the transaction (ADR-0009 B1, ADR-0025).
        await this.dispatcher.dispatchFor(aggregate);
      }
    }
    throw new DomainEventDispatchLimitError(MAX_DISPATCH_ROUNDS);
  }

  private requireScope(operation: string): UnitOfWorkScope {
    const scope = this.scopes.getStore();
    if (scope === undefined) {
      throw new UnitOfWorkNotActiveError(operation);
    }
    return scope;
  }
}
