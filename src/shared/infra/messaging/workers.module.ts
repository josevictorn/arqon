import { Module } from "@nestjs/common";
import { EventDeliveryExecutor } from "./delivery/event-delivery.executor";
import { EventDeliveryListener } from "./delivery/event-delivery.listener";
import { EventDeliveryMetrics } from "./delivery/event-delivery.metrics";
import { EventDeliveryQueue } from "./delivery/event-delivery.queue";
import { EventDeliveryWorker } from "./delivery/event-delivery.worker";
import { EventQueueMetrics } from "./delivery/event-queue.metrics";
import { OutboxCleanupJob } from "./outbox-cleanup.job";

/**
 * Background workers (ADR-0039): the delivery worker (T4.11b), its `LISTEN`
 * (T4.11c) and the Outbox cleanup (T4.12b) plug in here. Loaded by the worker
 * process and, with `RUN_WORKERS_IN_API=true`, by the API.
 *
 * Shutdown order: delivery worker → `LISTEN` connection → stores. Whatever
 * runs here stops in `onModuleDestroy` (Nest calls the ones of a module at once,
 * so the listener itself waits for the delivery worker) and may still use the stores there: Nest destroys the global store
 * modules last. So never mark this module `@Global()`
 * (`test/workers-module.e2e-spec.ts` guards it).
 */
@Module({
  providers: [
    EventDeliveryQueue,
    EventDeliveryMetrics,
    EventQueueMetrics,
    EventDeliveryExecutor,
    EventDeliveryWorker,
    EventDeliveryListener,
    OutboxCleanupJob,
  ],
})
export class WorkersModule {}
