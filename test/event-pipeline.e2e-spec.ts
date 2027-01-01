import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { MemberAuthorizationPort } from "@/shared/application/auth/member-authorization.port";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { MongoReadService } from "@/shared/infra/database/mongodb/mongo-read.service";
import { PrismaService } from "@/shared/infra/database/prisma/prisma.service";
import { EventDeliveryWorker } from "@/shared/infra/messaging/delivery/event-delivery.worker";
import { EventDeliveryRedrive } from "@/shared/infra/messaging/event-delivery.redrive";
import { FakeMemberAuthorization } from "@/test/fakes/fake-member-authorization";
import { loginAs, type TestLogin } from "@/test/support/access-token";
import { redeliver } from "@/test/support/create-consumer-test-module";
import { createTestApp, type TestApp } from "@/test/support/create-test-app";
import { drainEventDeliveries } from "@/test/support/drain-event-deliveries";
import { eventually } from "@/test/support/eventually";
import {
  ExampleWidgetActivitySubscriber,
  WIDGET_ACTIVITY_CONSUMER,
} from "@/test/support/example-module/application/subscribers/example-widget-activity.subscriber";
import { ExampleHttpModule } from "@/test/support/example-module/example-http.module";
import { WIDGET_VIEW_CONSUMER } from "@/test/support/example-module/infra/persistence/mongodb/projectors/example-widget.projector";
import {
  EXAMPLE_WIDGET_VIEW,
  type ExampleWidgetView,
} from "@/test/support/example-module/infra/persistence/mongodb/schemas/example-widget.view";
import { createExampleTables } from "@/test/support/example-module/infra/persistence/prisma/example-tables";
import { EXAMPLE_WIDGETS_PATH } from "@/test/support/example-module/presentation/http/controllers/example-widgets.controller";
import { LogCapture } from "@/test/support/log-capture";
import { ownerQuery } from "@/test/support/outbox-rows";

const ORGANIZATION_ID = UniqueEntityID.create().toString();
const OTHER_ORGANIZATION_ID = UniqueEntityID.create().toString();
const MAX_ATTEMPTS = 2;

interface WidgetRequest {
  readonly correlationId?: string | undefined;
  readonly method: "GET" | "PATCH" | "POST";
  readonly organizationId?: string;
  readonly title?: string;
  readonly widgetId?: string;
}

interface DeliveryRow {
  readonly attempts: number;
  readonly consumer: string;
  readonly id: string;
  readonly status: string;
}

/**
 * The whole path of an Integration Event (T4.14): `POST` → Command → Outbox +
 * deliveries → worker → subscriber (PostgreSQL) and projector (MongoDB) →
 * `GET`. One app: the worker runs for the first test and is then stopped, so
 * the others run the queue step by step with `drainEventDeliveries`.
 */
describe("event pipeline (T4.14)", () => {
  const capture = new LogCapture();
  const members = new FakeMemberAuthorization();
  let login: TestLogin;
  let testApp: TestApp;

  const request = ({
    correlationId,
    method,
    organizationId = ORGANIZATION_ID,
    title,
    widgetId,
  }: WidgetRequest) =>
    testApp.inject({
      headers: {
        ...login.headers,
        "x-organization-id": organizationId,
        ...(correlationId ? { "x-correlation-id": correlationId } : {}),
      },
      method,
      ...(title === undefined ? {} : { payload: { title } }),
      url: ["", EXAMPLE_WIDGETS_PATH, widgetId]
        .filter((part) => part !== undefined)
        .join("/"),
    });

  const createWidget = async (
    title: string,
    correlationId?: string
  ): Promise<string> => {
    const response = await request({ correlationId, method: "POST", title });
    expect(response.statusCode).toBe(201);
    return response.json<{ id: string }>().id;
  };

  const renameWidget = async (widgetId: string, title: string) => {
    const response = await request({ method: "PATCH", title, widgetId });
    expect(response.statusCode).toBe(200);
  };

  const expectView = async (widgetId: string, title: string) => {
    const response = await request({ method: "GET", widgetId });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      id: widgetId,
      organizationId: ORGANIZATION_ID,
      title,
    });
  };

  /** Rows of the subscriber, in the order it wrote them. */
  const activityTitles = async (widgetId: string): Promise<string[]> => {
    const rows = await ownerQuery<{ title: string }>(
      `SELECT title FROM example_widget_activities
        WHERE widget_id = $1 ORDER BY seq`,
      [widgetId]
    );
    return rows.map(({ title }) => title);
  };

  const deliveriesOf = (widgetId: string): Promise<DeliveryRow[]> =>
    ownerQuery<DeliveryRow>(
      `SELECT d.id, d.consumer, d.status::text AS status, d.attempts
         FROM event_deliveries d JOIN outbox_events e ON e.id = d.event_id
        WHERE e.aggregate_id = $1 ORDER BY d.seq`,
      [widgetId]
    );

  const drain = (skipBackoff = false) =>
    drainEventDeliveries(testApp.app, { skipBackoff });

  /** The next `attempts` of the subscriber fail for this widget. */
  const failSubscriber = (widgetId: string, attempts: number) =>
    testApp.app
      .get(ExampleWidgetActivitySubscriber)
      .failures.set(widgetId, attempts);

  beforeAll(async () => {
    vi.stubEnv("RUN_WORKERS_IN_API", "true");
    // Long on purpose: only the `LISTEN` can wake the worker in time.
    vi.stubEnv("EVENT_WORKER_POLL_INTERVAL_MS", "600000");
    vi.stubEnv("EVENT_DELIVERY_MAX_ATTEMPTS", String(MAX_ATTEMPTS));
    vi.stubEnv("LOG_LEVEL", "info");
    // `eventually` repeats the GET: it must not run into a 429.
    vi.stubEnv("RATE_LIMIT_DEFAULT_LIMIT", "10000");
    vi.stubEnv("RATE_LIMIT_ORG_DEFAULT_RPM", "10000");
    await createExampleTables();
    testApp = await createTestApp({
      imports: [ExampleHttpModule],
      logDestination: capture.stream,
      overrides: [{ provide: MemberAuthorizationPort, useValue: members }],
    });
    login = await loginAs(testApp.app);
    for (const organizationId of [ORGANIZATION_ID, OTHER_ORGANIZATION_ID]) {
      members.addMember({ organizationId, userId: login.payload.sub });
    }
  });

  afterAll(async () => {
    // Before the setup drops the schema: `close` stops the worker first.
    await testApp?.close();
    vi.unstubAllEnvs();
  });

  describe("with the worker on", () => {
    it("wakes by LISTEN and serves the created widget from the view", async () => {
      const widgetId = await createWidget("Lamp");

      await eventually(() => expectView(widgetId, "Lamp"));
      await eventually(async () =>
        expect(await deliveriesOf(widgetId)).toEqual([])
      );

      expect(await activityTitles(widgetId)).toEqual(["Lamp"]);
    });
  });

  describe("step by step", () => {
    beforeAll(async () => {
      // `drainEventDeliveries` must be the only one to claim.
      await testApp.app.get(EventDeliveryWorker).stop();
    });

    beforeEach(() => {
      capture.clear();
    });

    it("shows the new name after a rename", async () => {
      const widgetId = await createWidget("Chair");
      await drain();
      await renameWidget(widgetId, "Armchair");

      // Eventual consistency: the view changes only with the delivery.
      await expectView(widgetId, "Chair");
      await drain();

      await expectView(widgetId, "Armchair");
      expect(await activityTitles(widgetId)).toEqual(["Chair", "Armchair"]);
    });

    it("keeps the view and the single effect when the projector gets the event again", async () => {
      const widgetId = await createWidget("Table");
      await drain();
      const view = () =>
        testApp.app
          .get(MongoReadService)
          .collection<ExampleWidgetView & { _id: string }>(EXAMPLE_WIDGET_VIEW)
          .findOne({ _id: widgetId });
      const before = await view();
      const [event] = await ownerQuery<{ id: string }>(
        "SELECT id FROM outbox_events WHERE aggregate_id = $1",
        [widgetId]
      );

      await redeliver(event?.id ?? "", WIDGET_VIEW_CONSUMER, widgetId);
      expect(await drain()).toBe(1);

      // The whole document, so that a control field would show up.
      expect(before).toStrictEqual({
        _id: widgetId,
        organizationId: ORGANIZATION_ID,
        title: "Table",
      });
      expect(await view()).toStrictEqual(before);
      expect(await activityTitles(widgetId)).toEqual(["Table"]);
    });

    it("isolates a FAILED delivery, and a redrive completes it", async () => {
      const widgetId = await createWidget("Sofa");
      failSubscriber(widgetId, MAX_ATTEMPTS);
      await drain(true);

      const [failed, ...others] = await deliveriesOf(widgetId);
      expect(others).toEqual([]);
      expect(failed).toMatchObject({
        attempts: MAX_ATTEMPTS,
        consumer: WIDGET_ACTIVITY_CONSUMER,
        status: "FAILED",
      });
      expect(
        capture.lines.filter(({ event }) => event === "event.delivery.dead")
      ).toMatchObject([
        { consumer: WIDGET_ACTIVITY_CONSUMER, reason: "max_attempts" },
      ]);
      // Every failed attempt was rolled back.
      expect(await activityTitles(widgetId)).toEqual([]);
      // The other consumer, and the other keys of this one, go on.
      await expectView(widgetId, "Sofa");
      const otherWidgetId = await createWidget("Shelf");
      await drain();
      expect(await activityTitles(otherWidgetId)).toEqual(["Shelf"]);

      const redrive = new EventDeliveryRedrive(testApp.app.get(PrismaService));
      expect(await redrive.redrive({ by: "id", id: failed?.id ?? "" })).toBe(1);
      expect(await drain()).toBe(1);

      expect(await activityTitles(widgetId)).toEqual(["Sofa"]);
      expect(await deliveriesOf(widgetId)).toEqual([]);
    });

    it("holds the second event of a widget until the first one succeeds", async () => {
      const widgetId = await createWidget("Desk");
      await renameWidget(widgetId, "Standing desk");
      failSubscriber(widgetId, 1);

      // The first is in backoff: the second is due, but must wait for it.
      await drain();
      expect(await activityTitles(widgetId)).toEqual([]);
      expect(await deliveriesOf(widgetId)).toMatchObject([
        { attempts: 1, consumer: WIDGET_ACTIVITY_CONSUMER, status: "PENDING" },
        { attempts: 0, consumer: WIDGET_ACTIVITY_CONSUMER, status: "PENDING" },
      ]);

      await drain(true);

      expect(await activityTitles(widgetId)).toEqual(["Desk", "Standing desk"]);
      expect(await deliveriesOf(widgetId)).toEqual([]);
    });

    it("carries the correlationId of the POST to the envelope and the delivery lines", async () => {
      const correlationId = "t414-correlation";
      const widgetId = await createWidget("Mirror", correlationId);
      await drain();

      const events = await ownerQuery<{ correlationId: string }>(
        `SELECT payload->>'correlationId' AS "correlationId"
           FROM outbox_events WHERE aggregate_id = $1`,
        [widgetId]
      );
      expect(events).toEqual([{ correlationId }]);
      const completed = capture.lines.filter(
        ({ event }) => event === "event.delivery.completed"
      );
      expect(completed.map(({ consumer }) => consumer).sort()).toEqual(
        [WIDGET_VIEW_CONSUMER, WIDGET_ACTIVITY_CONSUMER].sort()
      );
      for (const line of completed) {
        expect(line).toMatchObject({
          correlationId,
          tenantId: ORGANIZATION_ID,
        });
      }
    });

    it("does not let another organization read or rename the widget", async () => {
      const widgetId = await createWidget("Safe");
      await drain();
      const asOther = { organizationId: OTHER_ORGANIZATION_ID, widgetId };

      const read = await request({ ...asOther, method: "GET" });
      const rename = await request({
        ...asOther,
        method: "PATCH",
        title: "Stolen",
      });
      await drain();

      expect(read.statusCode).toBe(404);
      expect(rename.statusCode).toBe(404);
      await expectView(widgetId, "Safe");
    });
  });
});
