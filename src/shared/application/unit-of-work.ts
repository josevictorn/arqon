import type { z } from "zod";
import type { IntegrationEventContract } from "@/shared/contracts/events/define-integration-event-contract";
import type { AggregateRoot } from "@/shared/core/domain/aggregate-root";
import type { ConcurrencyError } from "@/shared/core/errors/common-errors";
import type { EventName } from "@/shared/core/events/event-name";
import type { Either } from "@/shared/core/logic/either";

/** Re-dispatch rounds before a handler cycle is reported (ADR-0025, item 3). */
export const MAX_DISPATCH_ROUNDS = 10;

/**
 * What a Command informs when it emits an Integration Event (ADR-0030, 4A).
 * `eventName` and `schemaVersion` come from the contract; the rest of the
 * envelope is filled from the request context, never by hand (ADR-0019).
 */
export interface IntegrationEventInput<TPayload extends z.ZodObject> {
  readonly aggregateId: string;
  /** The version the save writes: `aggregate.version + 1` (ADR-0030, 3A). */
  readonly aggregateVersion: number;
  readonly payload: z.input<TPayload>;
}

/**
 * One atomic write of a Command (ADR-0009, ADR-0030): the tenant for RLS, the
 * repositories, the Domain Events of the tracked aggregates and the Outbox
 * share one transaction. Every Command that changes an aggregate runs in it.
 */
export abstract class UnitOfWork {
  /**
   * Runs `work` in a transaction and commits only if it returns `Right`.
   * - `Left`: rollback, and the same `Left` is returned (ADR-0030, 2A);
   * - an `OptimisticLockException` from a repository: rollback and
   *   `left(ConcurrencyError)` (3A);
   * - any other exception: rollback and rethrow.
   *
   * A nested call joins the outer transaction; a `Left` or exception in it
   * marks the transaction rollback-only (5A).
   *
   * @throws RequestContextNotActiveError outside a unit of work context.
   * @throws UnitOfWorkRollbackOnlyError when the outer level returns `Right`
   *   after an inner level failed.
   */
  abstract execute<L, R>(
    work: () => Promise<Either<L, R>>
  ): Promise<Either<L | ConcurrencyError, R>>;

  /**
   * Registers an aggregate whose Domain Events are dispatched before commit.
   * @throws UnitOfWorkNotActiveError outside `execute`.
   */
  abstract track(aggregate: AggregateRoot<unknown>): void;

  /**
   * Adds an Integration Event to the Outbox of the current transaction.
   * @throws InvalidIntegrationEventError when the payload or the envelope
   *   breaks the contract (programming error, never a `Left`).
   * @throws UnitOfWorkNotActiveError outside `execute`.
   */
  abstract addIntegrationEvent<
    TName extends EventName,
    TPayload extends z.ZodObject,
  >(
    contract: IntegrationEventContract<TName, TPayload>,
    event: IntegrationEventInput<TPayload>
  ): void;
}

/** `track` / `addIntegrationEvent` called outside `execute`. */
export class UnitOfWorkNotActiveError extends Error {
  constructor(operation: string) {
    super(
      `UnitOfWork.${operation} called outside uow.execute(): wrap the Command in a unit of work.`
    );
    this.name = "UnitOfWorkNotActiveError";
  }
}

/**
 * A nested `execute` failed (`Left` or exception) but the outer level returned
 * `Right`. The transaction was rolled back; propagate the inner failure
 * instead of swallowing it (ADR-0030, 5A).
 */
export class UnitOfWorkRollbackOnlyError extends Error {
  constructor() {
    super(
      "UnitOfWork transaction is rollback-only: a nested execute() failed but the outer one returned Right. Nothing was committed."
    );
    this.name = "UnitOfWorkRollbackOnlyError";
  }
}

/** Payload or envelope that breaks the Integration Event contract. */
export class InvalidIntegrationEventError extends Error {
  constructor(eventName: string, cause: unknown) {
    super(
      `Integration Event "${eventName}" does not match its contract (ADR-0020).`,
      { cause }
    );
    this.name = "InvalidIntegrationEventError";
  }
}

/** An `orderingKey` that throws or does not return a non-empty string. */
export class InvalidOrderingKeyError extends Error {
  constructor(
    { consumer, eventName }: { consumer: string; eventName: string },
    options?: ErrorOptions
  ) {
    super(
      `orderingKey of consumer "${consumer}" for "${eventName}" must return a non-empty string: it is a pure function of the envelope (ADR-0039).`,
      options
    );
    this.name = "InvalidOrderingKeyError";
  }
}

/** Domain Event handlers keep raising events past the re-dispatch limit. */
export class DomainEventDispatchLimitError extends Error {
  constructor(limit: number) {
    super(
      `Domain Events still pending after ${limit} dispatch rounds: a handler cycle keeps raising events.`
    );
    this.name = "DomainEventDispatchLimitError";
  }
}
