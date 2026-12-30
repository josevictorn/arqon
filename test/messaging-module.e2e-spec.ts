import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { createFastifyAdapter } from "@/shared/infra/http/bootstrap/create-fastify-adapter";
import { createTestApp } from "@/test/support/create-test-app";
import { WIDGET_ACTIVITY_CONSUMER } from "@/test/support/example-module/application/subscribers/example-widget-activity.subscriber";
import { ExampleModule } from "@/test/support/example-module/example.module";
import { WIDGET_VIEW_CONSUMER } from "@/test/support/example-module/infra/persistence/mongodb/projectors/example-widget.projector";
import { EXAMPLE_WIDGETS_PATH } from "@/test/support/example-module/presentation/http/controllers/example-widgets.controller";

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

  it("gives the worker the consumers of a module without its routes (ADR-0041)", async () => {
    const { WorkerAppModule } = await import("../src/worker-app.module");
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerAppModule, ExampleModule],
    }).compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(
      createFastifyAdapter({ TRUST_PROXY: false })
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    expect(
      [...app.get(IntegrationEventSubscriptions).consumersOf(EVENT_NAME)]
        .map(({ consumer }) => consumer)
        .sort()
    ).toEqual([WIDGET_ACTIVITY_CONSUMER, WIDGET_VIEW_CONSUMER].sort());
    const response = await app.inject({
      method: "POST",
      payload: { title: "Lamp" },
      url: `/${EXAMPLE_WIDGETS_PATH}`,
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});
