import { describe, expect, it } from "vitest";
import { eventually } from "./eventually";

describe("eventually", () => {
  it("repeats the assertion until it passes", async () => {
    let calls = 0;

    const result = await eventually(
      () => {
        calls += 1;
        expect(calls).toBe(3);
        return "done";
      },
      { intervalMs: 1 }
    );

    expect(result).toBe("done");
    expect(calls).toBe(3);
  });

  it("rejects with the last error after the timeout", async () => {
    await expect(
      eventually(() => Promise.reject(new Error("still wrong")), {
        intervalMs: 1,
        timeoutMs: 20,
      })
    ).rejects.toThrow("still wrong");
  });
});
