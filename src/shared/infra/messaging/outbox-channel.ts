/**
 * `NOTIFY` channel that wakes the delivery worker (ADR-0039): written by the
 * `PrismaUnitOfWork`, listened to by the worker.
 */
export const OUTBOX_CHANNEL = "outbox_new_event";
