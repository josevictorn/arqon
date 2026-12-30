import { Module } from "@nestjs/common";
import { EventDeliveryQueue } from "./delivery/event-delivery.queue";

/**
 * Background workers (ADR-0039): the delivery worker (T4.11b/c) and the
 * Outbox cleanup (T4.12b) plug in here. Loaded by the worker process and, with
 * `RUN_WORKERS_IN_API=true`, by the API.
 *
 * Shutdown order: delivery worker → `LISTEN` connection → stores. Whatever
 * runs here stops in `onModuleDestroy` (the delivery worker first, then its
 * listener) and may still use the stores there: Nest destroys the global store
 * modules last. So never mark this module `@Global()`
 * (`test/workers-module.e2e-spec.ts` guards it).
 */
@Module({ providers: [EventDeliveryQueue] })
export class WorkersModule {}
