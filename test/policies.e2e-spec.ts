import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MemberAuthorizationPort } from "@/shared/application/auth/member-authorization.port";
import { UniqueEntityID } from "@/shared/core/domain/unique-entity-id";
import { FakeMemberAuthorization } from "@/test/fakes/fake-member-authorization";
import { loginAs, type TestLogin } from "@/test/support/access-token";
import { createTestApp, type TestApp } from "@/test/support/create-test-app";
import {
  FIXTURES_PREFIX,
  HttpFixturesModule,
  PoliciesProbe,
} from "@/test/support/http-fixtures.module";

const newId = () => UniqueEntityID.create().toString();

describe("@CheckPolicies() (T5.06c)", () => {
  const members = new FakeMemberAuthorization();
  let testApp: TestApp;
  let probe: PoliciesProbe;
  let login: TestLogin;
  let organizationId: string;

  const allow = (...action: string[]) =>
    members.addMember({
      organizationId,
      rawRules: [{ action, subject: "Invite" }],
      userId: login.payload.sub,
    });

  const get = (
    path: string,
    headers: Record<string, string> = { "x-organization-id": organizationId }
  ) =>
    testApp.inject({
      headers: { ...login.headers, ...headers },
      method: "GET",
      url: `/${FIXTURES_PREFIX}/policies/${path}`,
    });

  beforeAll(async () => {
    testApp = await createTestApp({
      imports: [HttpFixturesModule],
      overrides: [{ provide: MemberAuthorizationPort, useValue: members }],
    });
    probe = testApp.app.get(PoliciesProbe);
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    login = await loginAs(testApp.app, { sub: newId() });
    organizationId = newId();
    probe.handled = 0;
  });

  it("runs the handler for a member with the permission", async () => {
    allow("read", "delete");

    expect((await get("read")).statusCode).toBe(200);
    expect((await get("delete")).statusCode).toBe(200);
    expect(probe.handled).toBe(2);
  });

  it.each([
    ["en", "delete", ["read"]],
    ["pt-BR", "delete", ["read"]],
    ["en", "delete", ["delete"]],
    ["en", "read", ["update"]],
  ])(
    "answers 403 before the handler without the permission (%s, %s, only %j)",
    async (language, path, actions) => {
      allow(...actions);

      const response = await get(path, {
        "accept-language": language,
        "x-organization-id": organizationId,
      });

      expect(response.statusCode).toBe(403);
      expect(response.headers["content-type"]).toContain(
        "application/problem+json"
      );
      expect(response.json()).toMatchObject({ code: "COMMON.NOT_ALLOWED" });
      expect(probe.handled).toBe(0);
    }
  );

  it("never answers 2xx without a tenant", async () => {
    allow("manage");

    const responses = await Promise.all([
      get("read", {}),
      get("delete", {}),
      get("public", {}),
      // A public route ignores the organization, even when the request names it.
      get("public"),
    ]);

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([
      500, 500, 500, 500,
    ]);
    expect(probe.handled).toBe(0);
  });
});
