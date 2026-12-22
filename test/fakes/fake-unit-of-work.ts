import { AsyncLocalStorage } from "node:async_hooks";
import type { z } from "zod";
import {
  type RequestContext,
  RequestContextNotActiveError,
  type RequestContextPort,
} from "@/shared/application/context/request-context.port";
import {
  DomainEventDispatchLimitError,
  type IntegrationEventInput,
  InvalidIntegrationEventError,
  MAX_DISPATCH_ROUNDS,
  UnitOfWork,
  UnitOfWorkNotActiveError,
  UnitOfWorkRollbackOnlyError,
} from "@/shared/application/unit-of-work";
import type { IntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import type { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import { ConcurrencyError } from "@/shared/core/errors/common-errors";
import { DomainEventDispatcher } from "@/shared/core/events/domain-event-dispatcher";
import type { EventName } from "@/shared/core/events/event-name";
import type { IntegrationEventEnvelope } from "@/shared/core/events/integration-event";
import { type Either, left } from "@/shared/core/logic/either";
import { OptimisticLockException } from "@/shared/infra/database/optimistic-lock.exception";
import { buildOutboxEvent } from "@/shared/infra/database/prisma/build-outbox-event";
import type { InMemoryTransactional } from "@/test/support/in-memory-repository";
import { FakeRequestContext } from "./fake-request-context";

/** An Integration Event the fake "committed" (what the Outbox would hold). */
export interface PublishedIntegrationEvent {
  readonly envelope: IntegrationEventEnvelope<unknown>;
  /** Kafka headers of ADR-0019, as in `outbox_events.headers`. */
  readonly headers: Readonly<Record<string, string>>;
  readonly topic: string;
}

export interface FakeUnitOfWorkOptions {
  /** Default: a new one, so each test owns its handlers (ADR-0025, rule 5). */
  readonly dispatcher?: DomainEventDispatcher;
  /** In-memory state rolled back on `Left` or exception. */
  readonly repositories?: readonly InMemoryTransactional[];
  /** Default: an active `FakeRequestContext` (user, no tenant). */
  readonly requestContext?: RequestContextPort;
}

interface FakeScope {
  readonly aggregates: Set<AggregateRoot<unknown>>;
  readonly context: RequestContext;
  readonly pending: PublishedIntegrationEvent[];
  rollbackOnly: boolean;
}

/**
 * `UnitOfWork` for unit tests (T3.11) with the semantics of the
 * `PrismaUnitOfWork` (ADR-0030), proved by the shared contract suite
 * (`test/contracts/unit-of-work.contract.ts`):
 * - `Right` commits: the Integration Events go to `publishedEvents`;
 * - `Left` or exception: the enlisted repositories are restored and the
 *   events discarded; `OptimisticLockException` becomes `left(ConcurrencyError)`;
 * - Domain Events of tracked aggregates are dispatched before the commit by a
 *   real `DomainEventDispatcher`, with the same re-dispatch loop and limit;
 * - a nested `execute` joins the outer one and marks it rollback-only.
 *
 * There is no RLS: tenant isolation of in-memory repositories comes from
 * `TenantScopedInMemoryRepository`.
 */
export class FakeUnitOfWork extends UnitOfWork {
  readonly dispatcher: DomainEventDispatcher;
  readonly requestContext: RequestContextPort;
  /** Committed Integration Events, in commit order. */
  readonly publishedEvents: PublishedIntegrationEvent[] = [];
  private readonly repositories: InMemoryTransactional[];
  private readonly scopes = new AsyncLocalStorage<FakeScope>();

  constructor(options: FakeUnitOfWorkOptions = {}) {
    super();
    this.dispatcher = options.dispatcher ?? new DomainEventDispatcher();
    this.requestContext = options.requestContext ?? new FakeRequestContext();
    this.repositories = [...(options.repositories ?? [])];
  }

  /** Adds repositories whose state the unit of work rolls back. */
  enlist(...repositories: InMemoryTransactional[]): void {
    this.repositories.push(...repositories);
  }

  /** `envelope` of every committed Integration Event named `eventName`. */
  eventsNamed(eventName: string): IntegrationEventEnvelope<unknown>[] {
    return this.publishedEvents
      .filter(({ envelope }) => envelope.eventName === eventName)
      .map(({ envelope }) => envelope);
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

    const restores = this.repositories.map((repository) =>
      repository.snapshot()
    );
    const rollback = () => {
      for (const restore of restores) {
        restore();
      }
    };
    const scope: FakeScope = {
      aggregates: new Set(),
      context,
      pending: [],
      rollbackOnly: false,
    };

    try {
      const result = await this.scopes.run(scope, () =>
        this.runOutermost(scope, work)
      );
      if (result.isLeft()) {
        rollback();
        return result;
      }
      this.publishedEvents.push(...scope.pending);
      return result;
    } catch (error) {
      rollback();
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
    const context = this.requestContext.current() ?? scope.context;
    // Same envelope (and validation) as the `PrismaUnitOfWork`.
    const row = buildOutboxEvent(contract, event, context);
    const envelope = contract.parse(row.payload);
    if (envelope.isLeft()) {
      throw new InvalidIntegrationEventError(
        contract.eventName,
        envelope.value
      );
    }
    scope.pending.push({
      envelope: envelope.value,
      headers: { ...(row.headers as Record<string, string>) },
      topic: row.topic,
    });
  }

  private async runOutermost<L, R>(
    scope: FakeScope,
    work: () => Promise<Either<L, R>>
  ): Promise<Either<L, R>> {
    const result = await work();
    if (result.isLeft()) {
      return result;
    }
    await this.dispatchDomainEvents(scope);
    if (scope.rollbackOnly) {
      throw new UnitOfWorkRollbackOnlyError();
    }
    return result;
  }

  private async executeNested<L, R>(
    scope: FakeScope,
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

  private async dispatchDomainEvents(scope: FakeScope): Promise<void> {
    for (let round = 0; round < MAX_DISPATCH_ROUNDS; round += 1) {
      const pending = [...scope.aggregates].filter(
        (aggregate) => aggregate.domainEvents.length > 0
      );
      if (pending.length === 0) {
        return;
      }
      for (const aggregate of pending) {
        // biome-ignore lint/performance/noAwaitInLoops: handlers run one at a time, in order, as in the PrismaUnitOfWork (ADR-0025).
        await this.dispatcher.dispatchFor(aggregate);
      }
    }
    throw new DomainEventDispatchLimitError(MAX_DISPATCH_ROUNDS);
  }

  private requireScope(operation: string): FakeScope {
    const scope = this.scopes.getStore();
    if (scope === undefined) {
      throw new UnitOfWorkNotActiveError(operation);
    }
    return scope;
  }
}
