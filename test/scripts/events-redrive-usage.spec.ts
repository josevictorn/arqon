import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Vitest runs from the repository root (where vitest.config.mts lives).
const ROOT = process.cwd();
const SWC = resolve(ROOT, "node_modules/.bin/swc");

let buildDir = "";

beforeAll(() => {
  buildDir = mkdtempSync(join(tmpdir(), "events-redrive-usage-"));
  execFileSync(
    SWC,
    [
      "src",
      "--out-dir",
      buildDir,
      "--config-file",
      ".swcrc",
      "--strip-leading-paths",
      "--ignore",
      "**/*.spec.ts,**/*.int-spec.ts",
    ],
    { cwd: ROOT, stdio: "pipe" }
  );
});

afterAll(() => {
  rmSync(buildDir, { force: true, recursive: true });
});

// The redrive itself needs the stores: test/events-redrive.e2e-spec.ts.
describe("events-redrive arguments (T4.12b)", () => {
  /** No env on purpose: the arguments are checked before it is read. */
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["cli/events-redrive.js", ...args], {
      cwd: buildDir,
      encoding: "utf8",
      env: { NODE_PATH: resolve(ROOT, "node_modules") },
      timeout: 10_000,
    });

  it("without a filter, exits with code 1 and shows the usage", () => {
    const result = run();

    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("exactly one of --id, --consumer or --all");
    expect(result.stderr).toContain("Usage: pnpm events:redrive");
  });

  it("--help shows the usage and exits with code 0", () => {
    const result = run("--help");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("EVENT_DELIVERY_MAX_ATTEMPTS");
  });
});
