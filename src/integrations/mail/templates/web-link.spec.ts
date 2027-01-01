import { describe, expect, it } from "vitest";
import { buildWebLink, WEB_PATHS } from "./web-link";

describe("buildWebLink", () => {
  it.each([
    ["https://acme.test", "https://acme.test/verify-email"],
    ["https://acme.test/", "https://acme.test/verify-email"],
    ["https://acme.test/app", "https://acme.test/app/verify-email"],
  ])("opens the page under %s", (baseUrl, expected) => {
    expect(buildWebLink(baseUrl, WEB_PATHS.emailVerification)).toBe(expected);
  });

  it("encodes the token, which comes back whole", () => {
    const token = "a+b/c=&x=1#é ?";

    const link = buildWebLink(
      "https://acme.test",
      WEB_PATHS.passwordReset,
      token
    );

    expect(link).toBe(
      "https://acme.test/reset-password?token=a%2Bb%2Fc%3D%26x%3D1%23%C3%A9+%3F"
    );
    expect(new URL(link).searchParams.get("token")).toBe(token);
  });
});
