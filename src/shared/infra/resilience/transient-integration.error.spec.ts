import { describe, expect, it } from "vitest";
import { TransientIntegrationError } from "./transient-integration.error";

describe("TransientIntegrationError", () => {
  it.each([
    [429, true],
    [500, true],
    [503, true],
    [599, true],
    [400, false],
    [404, false],
    [422, false],
    [600, false],
  ])("isTransientStatus(%i) = %s", (status, expected) => {
    expect(TransientIntegrationError.isTransientStatus(status)).toBe(expected);
  });

  it("builds a rate_limited error from 429 and a server_error from 5xx", () => {
    const cause = new Error("upstream");

    expect(TransientIntegrationError.fromHttpStatus(429)).toMatchObject({
      failure: "rate_limited",
      upstreamStatus: 429,
    });
    expect(
      TransientIntegrationError.fromHttpStatus(502, { cause })
    ).toMatchObject({ cause, failure: "server_error", upstreamStatus: 502 });
  });

  it("refuses a status that is not transient", () => {
    expect(() => TransientIntegrationError.fromHttpStatus(422)).toThrow(
      RangeError
    );
  });

  it("builds timeout and network errors with their cause", () => {
    const cause = new Error("ECONNRESET");

    expect(TransientIntegrationError.timeout()).toMatchObject({
      failure: "timeout",
      name: "TransientIntegrationError",
      upstreamStatus: undefined,
    });
    expect(TransientIntegrationError.network(cause)).toMatchObject({
      cause,
      failure: "network",
    });
  });
});
