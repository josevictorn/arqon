import { verify } from "@node-rs/argon2";
import { describe, expect, it, vi } from "vitest";
import { describePasswordHasherGatewayContract } from "@/test/contracts/password-hasher-gateway.contract";
import { Argon2Hasher } from "./argon2-hasher";

// Keeps the real library; only lets one test make `verify` fail.
vi.mock("@node-rs/argon2", async (importOriginal) => {
  const original = await importOriginal<typeof import("@node-rs/argon2")>();
  return { ...original, verify: vi.fn(original.verify) };
});

describePasswordHasherGatewayContract("Argon2Hasher", () => new Argon2Hasher());

describe("Argon2Hasher", () => {
  it("hashes with Argon2id and the parameters of the project", async () => {
    const hash = await new Argon2Hasher().hash("correct horse 1");

    expect(hash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);
  });

  it("does not hide a failure that is not a malformed hash", async () => {
    const failure = new Error("out of memory");
    vi.mocked(verify).mockRejectedValueOnce(failure);

    await expect(new Argon2Hasher().verify("any", "any")).rejects.toBe(failure);
  });
});
