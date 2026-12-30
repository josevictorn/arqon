import { setTimeout as sleep } from "node:timers/promises";
import { Injectable } from "@nestjs/common";
import { IntegrationEventConsumer } from "@/shared/application/messaging/integration-event-consumer.decorator";
import { OnIntegrationEvent } from "@/shared/application/messaging/on-integration-event.decorator";
import { type Either, right } from "@/shared/core/logic/either";
import { widgetCreatedV1 } from "./event-contracts/widget-events.contract";

export const SLOW_HANDLER_STARTED = "test.slow_handler.started";
export const SLOW_HANDLER_FINISHED = "test.slow_handler.finished";

/** Long enough for a `SIGTERM` to arrive in the middle of it. */
const HANDLER_MS = 1500;

/** Same format as the log lines of the process. */
const report = (event: string) =>
  process.stdout.write(`${JSON.stringify({ event })}\n`);

/** Reports its start and end on stdout (`test/worker-process.e2e-spec.ts`). */
@Injectable()
@IntegrationEventConsumer({ name: "example.widget-slow" })
export class SlowWidgetConsumer {
  @OnIntegrationEvent(widgetCreatedV1)
  async onCreated(): Promise<Either<never, void>> {
    report(SLOW_HANDLER_STARTED);
    await sleep(HANDLER_MS);
    report(SLOW_HANDLER_FINISHED);
    return right(undefined);
  }
}
