import { AsyncLocalStorage } from "node:async_hooks";
import { Injectable } from "@nestjs/common";
import type { z } from "zod";
import {
  type RequestContext,
  RequestContextNotActiveError,
  RequestContextPort,
} from "@/shared/application/context/request-context.port";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import {
  DomainEventDispatchLimitError,
  type IntegrationEventInput,
  MAX_DISPATCH_ROUNDS,
  UnitOfWork,
  UnitOfWorkNotActiveError,
  UnitOfWorkRollbackOnlyError,
} from "@/shared/application/unit-of-work";
import type { IntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import type { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { ConcurrencyError } from "@/shared/core/errors/common-errors";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import type { EventName } from "@/shared/core/events/event-name";
import { type Either, type Left, left } from "@/shared/core/logic/either";
import { buildEventDeliveries } from "@/shared/infra/messaging/build-event-deliveries";
import { OUTBOX_CHANNEL } from "@/shared/infra/messaging/outbox-channel";
import { OptimisticLockException } from "../optimistic-lock.exception";
import { UnitOfWorkTimeoutError } from "../unit-of-work-timeout.error";
import { buildOutboxEvent, type OutboxEvent } from "./build-outbox-event";
import type { Prisma } from "./generated/client";
import { PrismaService } from "./prisma.service";

/** State of one outermost `execute`, shared by its nested calls and handlers. */
interface UnitOfWorkScope {
  readonly aggregates: Set<AggregateRoot<unknown>>;
  readonly context: RequestContext;
  readonly outbox: OutboxEvent[];
  rollbackOnly: boolean;
}

/**
 * How much later than ours Prisma's own transaction timeout fires. Ours must
 * come first: Prisma's rolls back, but keeps waiting for the callback, so a
 * handler that never settles would never return.
 */
const PRISMA_TIMEOUT_MARGIN_MS = 5000;

/** Rejects after `timeoutMs`; `work` itself cannot be cancelled. */
const withTimeout = async <T>(
  timeoutMs: number,
  work: () => Promise<T>
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new UnitOfWorkTimeoutError(timeoutMs)),
      timeoutMs
    );
  });
  try {
    return await Promise.race([work(), expired]);
  } finally {
    clearTimeout(timer);
  }
};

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
 * Domain Event re-dispatch loop → Outbox → deliveries (one per consumer) →
 * `pg_notify` → commit. Changing it breaks ADR-0017 (handlers must see the
 * tenant) or ADR-0039.
 */
@Injectable()
export class PrismaUnitOfWork extends UnitOfWork {
  private readonly scopes = new AsyncLocalStorage<UnitOfWorkScope>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatcher: DomainEventDispatcher,
    private readonly requestContext: RequestContextPort,
    private readonly subscriptions: IntegrationEventSubscriptions
  ) {
    super();
  }

  execute<L, R>(
    work: () => Promise<Either<L, R>>
  ): Promise<Either<L | ConcurrencyError, R>> {
    return this.run(work);
  }

  /**
   * `execute` in a transaction that may last up to `timeoutMs`, instead of
   * Prisma's 5 s. Only for the `EventDeliveryExecutor` (ADR-0039): it is not
   * part of the `UnitOfWork` port. Nested, it joins the outer transaction and
   * its timeout.
   *
   * On timeout nothing is written, but `work` keeps running: its next query
   * fails, while external I/O already started may still complete.
   *
   * @throws UnitOfWorkTimeoutError after the rollback.
   */
  executeWithTimeout<L, R>(
    timeoutMs: number,
    work: () => Promise<Either<L, R>>
  ): Promise<Either<L | ConcurrencyError, R>> {
    return this.run(work, timeoutMs);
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

  private async run<L, R>(
    work: () => Promise<Either<L, R>>,
    timeoutMs?: number
  ): Promise<Either<L | ConcurrencyError, R>> {
    const outer = this.scopes.getStore();
    if (outer !== undefined) {
      return this.executeNested(outer, work);
    }

    const context = this.requestContext.current();
    if (context === undefined) {
      throw new RequestContextNotActiveError("execute (UnitOfWork)");
    }

    const transactionOptions =
      timeoutMs === undefined
        ? undefined
        : { timeout: timeoutMs + PRISMA_TIMEOUT_MARGIN_MS };
    try {
      return await this.prisma.rootClient.$transaction((tx) => {
        const scope: UnitOfWorkScope = {
          aggregates: new Set(),
          context,
          outbox: [],
          rollbackOnly: false,
        };
        return this.prisma.runInTransaction(tx, () =>
          this.scopes.run(scope, () => {
            if (timeoutMs === undefined) {
              return this.runOutermost(tx, scope, work);
            }
            return withTimeout(timeoutMs, async () => {
              await this.applyStatementTimeout(tx, timeoutMs);
              return this.runOutermost(tx, scope, work);
            });
          })
        );
      }, transactionOptions);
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

    await this.writeIntegrationEvents(tx, scope.outbox);

    if (scope.rollbackOnly) {
      throw new UnitOfWorkRollbackOnlyError();
    }
    return result;
  }

  /** Outbox, then one `PENDING` delivery per consumer (ADR-0039, item 3). */
  private async writeIntegrationEvents(
    tx: Prisma.TransactionClient,
    outbox: readonly OutboxEvent[]
  ): Promise<void> {
    if (outbox.length === 0) {
      return;
    }
    const deliveries = buildEventDeliveries(
      outbox.map(({ envelope }) => envelope),
      this.subscriptions
    );
    await tx.outboxEvent.createMany({ data: outbox.map(({ row }) => row) });
    if (deliveries.length === 0) {
      return; // Nobody consumes these events: no one to wake up.
    }
    await tx.eventDelivery.createMany({
      data: deliveries.map(({ consumer, eventId, orderingKey }) => ({
        consumer,
        eventId,
        id: UniqueEntityID.create().toString(),
        orderingKey,
      })),
    });
    // Delivered by PostgreSQL only after COMMIT, never on rollback.
    await tx.$executeRaw`SELECT pg_notify(${OUTBOX_CHANNEL}, '')`;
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

  /**
   * The rollback waits for the query in progress: without this limit, one
   * stuck on a lock would hold the connection long after the timeout.
   */
  private async applyStatementTimeout(
    tx: Prisma.TransactionClient,
    timeoutMs: number
  ): Promise<void> {
    await tx.$executeRaw`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`;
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
