import { Injectable, Module } from "@nestjs/common";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { SessionRevocationPort } from "@/shared/application/auth/session-revocation.port";
import { SessionRevocationModule } from "@/shared/infra/auth/session-revocation.module";
import { RedisService } from "@/shared/infra/cache/redis.service";
import { loginAs } from "@/test/support/access-token";
import { createTestApp, type TestApp } from "@/test/support/create-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
} from "@/test/support/http-fixtures.module";
import { LogCapture } from "@/test/support/log-capture";

const BASE = `/${FIXTURES_PREFIX}/auth`;
const ONE_HOUR_MS = 3_600_000;

/** Revokes as `iam` will (T6.03): from its own module, through the port. */
@Injectable()
class Logout {
  constructor(private readonly sessions: SessionRevocationPort) {}

  execute(sessionId: string): Promise<void> {
    return this.sessions.revoke(sessionId);
  }
}

@Module({ imports: [SessionRevocationModule], providers: [Logout] })
class LogoutModule {}

describe("Authentication (T5.06a)", () => {
  const capture = new LogCapture();
  let testApp: TestApp;

  const get = async (url: string, headers: Record<string, string> = {}) => {
    const response = await testApp.inject({ headers, method: "GET", url });
    await LogCapture.settle();
    return response;
  };

  const expiredLogin = async () => {
    vi.useFakeTimers({ now: Date.now() - ONE_HOUR_MS, toFake: ["Date"] });
    try {
      return await loginAs(testApp.app);
    } finally {
      vi.useRealTimers();
    }
  };

  beforeAll(async () => {
    vi.stubEnv("LOG_LEVEL", "info");
    testApp = await createTestApp({
      imports: [HttpFixturesModule, LogoutModule],
      logDestination: capture.stream,
    });
  });

  afterAll(async () => {
    await testApp.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    capture.clear();
  });

  it.each([
    ["en", "Log in to continue."],
    ["pt-BR", "Entre na sua conta para continuar."],
  ])(
    "answers the same 401 whatever is wrong with the token (%s)",
    async (language, detail) => {
      const { headers: expired } = await expiredLogin();
      const attempts = [
        {},
        { authorization: "Bearer not-a-jwt" },
        { ...expired },
      ];

      const responses = await Promise.all(
        attempts.map((headers) =>
          get(`${BASE}/me`, { ...headers, "accept-language": language })
        )
      );

      for (const response of responses) {
        expect(response.statusCode).toBe(401);
        expect(response.headers["content-type"]).toContain(
          "application/problem+json"
        );
        expect(response.headers["www-authenticate"]).toBe("Bearer");
        expect(response.json()).toEqual({
          code: "COMMON.UNAUTHENTICATED",
          correlationId: response.headers["x-correlation-id"],
          detail,
          instance: `${BASE}/me`,
          status: 401,
          timestamp: expect.any(String),
          title: "Unauthorized",
          traceId: null,
          type: "about:blank",
        });
      }
      // Only the log tells them apart.
      expect(
        capture
          .canonical()
          .map((line) => line.authFailure)
          .sort()
      ).toEqual(["expired", "invalid", "missing"]);
    }
  );

  it("protects a route without any authentication decorator", async () => {
    const { headers } = await loginAs(testApp.app);

    expect((await get(`${BASE}/bare`)).statusCode).toBe(401);
    expect((await get(`${BASE}/bare`, headers)).statusCode).toBe(200);
  });

  it("gives the user to the controller and to the request context", async () => {
    const { headers, payload } = await loginAs(testApp.app, { mfa: true });

    const response = await get(`${BASE}/me`, headers);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      actor: {
        actorId: payload.sub,
        actorType: "USER",
        ipAddress: "127.0.0.1",
      },
      user: { mfa: true, sessionId: payload.sid, userId: payload.sub },
    });
  });

  it("refuses the same token right after another module revokes its session", async () => {
    const { headers, payload } = await loginAs(testApp.app);
    const before = await get(`${BASE}/me`, headers);

    await testApp.app.get(Logout, { strict: false }).execute(payload.sid);
    const after = await get(`${BASE}/me`, {
      ...headers,
      "accept-language": "pt-BR",
    });

    expect(before.statusCode).toBe(200);
    expect(after.statusCode).toBe(401);
    expect(after.headers["www-authenticate"]).toBe("Bearer");
    expect(after.json()).toMatchObject({
      code: "IAM.SESSION_EXPIRED_OR_REVOKED",
      detail: "Sua sessão foi encerrada. Entre novamente.",
    });
  });

  it.each([
    "/health/live",
    "/health/ready",
    "/metrics",
    "/docs",
    "/docs/openapi.json",
  ])("serves %s without a token", async (url) => {
    expect((await get(url)).statusCode).toBe(200);
  });

  it("counts the rate limit per user on the same IP, so it runs before RateLimitGuard", async () => {
    const first = await loginAs(testApp.app);
    const second = await loginAs(testApp.app);

    const statuses = [
      (await get(`${BASE}/limited`, first.headers)).statusCode,
      (await get(`${BASE}/limited`, second.headers)).statusCode,
      (await get(`${BASE}/limited`, first.headers)).statusCode,
    ];

    expect(statuses).toEqual([200, 200, 429]);
  });

  it("logs the user and never the token", async () => {
    const { headers, payload, token } = await loginAs(testApp.app);

    await get(`${BASE}/me`, headers);

    expect(capture.canonical()).toEqual([
      expect.objectContaining({ statusCode: 200, userId: payload.sub }),
    ]);
    expect(capture.raw).not.toContain(token);
  });

  it("documents the login as required, except on public operations", async () => {
    const { paths, security } = (await get("/docs/openapi.json")).json();

    expect(security).toEqual([{ bearer: [] }]);
    expect(paths[`${BASE}/me`].get).not.toHaveProperty("security");
    expect(paths["/health/live"].get.security).toEqual([{}]);
  });

  // Last one: it leaves the app without Redis.
  it("denies an authenticated route while Redis is down", async () => {
    const { headers } = await loginAs(testApp.app);
    const before = await get(`${BASE}/unlimited`, headers);

    testApp.app.get(RedisService).client.disconnect();
    const after = await get(`${BASE}/unlimited`, headers);

    expect(before.statusCode).toBe(200);
    expect(after.statusCode).toBe(500);
    expect(after.json()).toMatchObject({ code: "COMMON.INTERNAL_ERROR" });
  });
});
