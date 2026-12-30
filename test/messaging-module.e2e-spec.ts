import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { createTestApp } from "@/test/support/create-test-app";

const EVENT_NAME = "example.widget.created.v1";

describe("MessagingModule (T4.10a)", () => {
  it("boots with the AppModule and no consumers", async () => {
    const { app, close } = await createTestApp();

    expect(
      app.get(IntegrationEventSubscriptions).consumersOf(EVENT_NAME)
    ).toEqual([]);
    await close();
  });

  it("is loaded by the worker too", async () => {
    const { WorkerAppModule } = await import("../src/worker-app.module");
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerAppModule],
    }).compile();
    await moduleRef.init();

    expect(
      moduleRef.get(IntegrationEventSubscriptions).consumersOf(EVENT_NAME)
    ).toEqual([]);
    await moduleRef.close();
  });
});
