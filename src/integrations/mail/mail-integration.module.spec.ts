import { Global, Module } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "@/shared/infra/config/env.schema";
import { EnvService } from "@/shared/infra/config/env.service";
import { createPinoLogger } from "@/shared/infra/observability/logging/pino-options";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { MetricsRegistry } from "@/shared/infra/observability/metrics/metrics-registry";
import { ResilienceModule } from "@/shared/infra/resilience/resilience.module";
import { describeMailGatewayContract } from "@/test/contracts/mail-gateway.contract";
import { eventually } from "@/test/support/eventually";
import { LogCapture } from "@/test/support/log-capture";
import { TestSmtpServer } from "@/test/support/smtp-server";
import {
  MailAuthenticationError,
  MailGateway,
  MailRejectedError,
  type SendMailInput,
} from "./contracts/mail.gateway";
import { MailIntegrationModule } from "./mail-integration.module";
import { NodemailerAdapter } from "./providers/smtp/nodemailer.adapter";

const MESSAGE: SendMailInput = {
  args: { recipientName: "Secret Name" },
  locale: "en",
  template: "iam.account_deletion_canceled",
  to: "ana@acme.test",
};
const PRIVATE_DATA = [
  "ana@acme.test",
  "Secret Name",
  "Your account deletion was canceled",
];
/** 1 attempt + 3 retries of the policy. */
const POLICY_ATTEMPTS = 4;

const testEnvModule = (port: number, logs: LogCapture, extra: Partial<Env>) => {
  const env = new EnvService({
    APP_NAME: "Acme",
    APP_SLUG: "acme",
    APP_WEB_URL: "https://acme.test",
    CORS_ORIGINS: [] as string[],
    JWT_PREVIOUS_PUBLIC_KEYS: [] as Env["JWT_PREVIOUS_PUBLIC_KEYS"],
    MAIL_FROM: "Acme <no-reply@acme.test>",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: port,
    SMTP_SECURE: false,
    ...extra,
  } as Env);
  const logger = createPinoLogger(
    { LOG_LEVEL: "debug", NODE_ENV: "test", OTEL_SERVICE_NAME: "acme-api" },
    logs.stream
  );
  const providers = [
    { provide: EnvService, useValue: env },
    { provide: ROOT_LOGGER, useValue: logger },
    { provide: MetricsRegistry, useValue: new MetricsRegistry(env) },
  ];
  @Global()
  @Module({ exports: providers, providers })
  class TestEnvModule {}
  return TestEnvModule;
};

/** The adapter as the app builds it, against a local SMTP server. */
describe("MailIntegrationModule", () => {
  let server: TestSmtpServer;
  let logs: LogCapture;
  let moduleRef: TestingModule;
  let mail: MailGateway;

  const build = async (extra: Partial<Env> = {}): Promise<void> => {
    moduleRef = await Test.createTestingModule({
      imports: [
        testEnvModule(server.port, logs, extra),
        ResilienceModule,
        MailIntegrationModule,
      ],
    }).compile();
    await moduleRef.init();
    mail = moduleRef.get(MailGateway);
    // Retry delays of 0 ms: real timers, fast test. Only after the boot: Nest
    // builds its internal ids with `Math.random`.
    vi.spyOn(Math, "random").mockReturnValue(0);
  };

  const failureOf = async (sending: Promise<unknown>): Promise<Error> => {
    try {
      await sending;
    } catch (error) {
      return error as Error;
    }
    throw new Error("Expected the message to fail.");
  };

  beforeEach(async () => {
    logs = new LogCapture();
    server = new TestSmtpServer();
    await server.start();
    await build();
  });

  afterEach(async () => {
    await moduleRef.close();
    await server.stop();
    vi.restoreAllMocks();
  });

  describeMailGatewayContract("NodemailerAdapter", () => ({
    countOf: (address) =>
      server.received.filter(({ recipients }) => recipients.includes(address))
        .length,
    mail,
    refuse: (address) => server.refusedAddresses.add(address),
  }));

  it("binds the gateway to the SMTP adapter", () => {
    expect(mail).toBeInstanceOf(NodemailerAdapter);
  });

  it.each(["CONNECT", "MAIL", "RCPT", "DATA", "MESSAGE"])(
    "retries a 4xx to %s, then reports it as transient",
    async (verb) => {
      server.replies.set(verb, "451 Try again later");

      await expect(mail.send(MESSAGE)).rejects.toMatchObject({
        failure: "server_error",
        name: "TransientIntegrationError",
      });

      expect(server.connections).toBe(POLICY_ATTEMPTS);
    }
  );

  it.each(["MAIL", "RCPT", "DATA", "MESSAGE"])(
    "returns MailRejectedError for a 5xx to %s, without a retry",
    async (verb) => {
      server.replies.set(verb, "554 Refused");

      const result = await mail.send(MESSAGE);

      expect(result.value).toBeInstanceOf(MailRejectedError);
      expect(server.connections).toBe(1);
    }
  );

  it("reports an unreachable server as a transient network error", async () => {
    await server.stop();

    await expect(mail.send(MESSAGE)).rejects.toMatchObject({
      failure: "network",
      name: "TransientIntegrationError",
    });
  });

  it("does not take a server that asks for a login as a rejection", async () => {
    server.replies.set("MAIL", "530 5.7.0 Authentication required");

    await expect(mail.send(MESSAGE)).rejects.toBeInstanceOf(
      MailAuthenticationError
    );
    expect(server.connections).toBe(1);
  });

  it("never sends the password without TLS", async () => {
    await moduleRef.close();
    vi.restoreAllMocks();
    await build({ SMTP_PASSWORD: "hunter2", SMTP_USER: "acme" });
    server.replies.set("EHLO", "250-test\r\n250 AUTH PLAIN LOGIN");
    server.replies.set("STARTTLS", "502 Not implemented");

    await expect(mail.send(MESSAGE)).rejects.toMatchObject({
      failure: "network",
    });

    expect(server.commands).not.toContain("AUTH");
    expect(server.received).toEqual([]);
  });

  it("closes the connection when the signal aborts", async () => {
    // The raw method: under the policy, the signal is the one of the attempt.
    const send = NodemailerAdapter.prototype.send.bind(mail);
    server.replies.set("DATA", null);
    const controller = new AbortController();

    const failure = failureOf(send(MESSAGE, controller.signal));
    await eventually(() => {
      expect(server.commands).toContain("DATA");
    });
    controller.abort();

    expect((await failure).name).toBe("AbortError");
    await eventually(() => {
      expect(server.openSockets).toBe(0);
    });
  });

  it("sends to one address, never to a list", async () => {
    await mail.send({ ...MESSAGE, to: "a@acme.test, b@acme.test" });

    const recipients = server.received.flatMap((message) => message.recipients);
    expect(recipients).not.toContain("a@acme.test");
    expect(recipients).not.toContain("b@acme.test");
  });

  it.each([
    [
      "a 4xx",
      "451 <ana@acme.test> try again: Your account deletion was canceled",
    ],
    ["a refused login", "530 <ana@acme.test> log in first"],
  ])(
    "keeps private data out of the error and the log of %s",
    async (_, answer) => {
      server.replies.set("RCPT", answer);

      const error = await failureOf(mail.send(MESSAGE));
      moduleRef.get(ROOT_LOGGER).error({ err: error }, "delivery failed");

      expect(logs.lines.length).toBeGreaterThan(0);
      for (const value of PRIVATE_DATA) {
        expect(`${error.stack}${JSON.stringify(error)}`).not.toContain(value);
        expect(logs.raw).not.toContain(value);
      }
    }
  );

  it("keeps private data out of the rejection", async () => {
    server.refusedAddresses.add(MESSAGE.to);

    const { value } = await mail.send(MESSAGE);

    for (const data of PRIVATE_DATA) {
      expect(JSON.stringify(value)).not.toContain(data);
      expect(logs.raw).not.toContain(data);
    }
  });
});
