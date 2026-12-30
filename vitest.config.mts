import { resolve } from "node:path";
import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

const root = import.meta.dirname;

const alias = {
  "@/integrations": resolve(root, "src/integrations"),
  "@/modules": resolve(root, "src/modules"),
  "@/shared": resolve(root, "src/shared"),
  "@/test": resolve(root, "test"),
};

/**
 * What `vi.useFakeTimers()` fakes: timers and `Date` only (Vitest <= 3 default).
 * Vitest >= 4 also fakes `process.hrtime` and `performance` by default; the
 * event loop utilization interval of `collectDefaultMetrics` (one per
 * `MetricsRegistry`, never cleared) then measures `uptime - 0` after the fake
 * window and calls `observe` ~uptime/100ms times: `test:cov` spins for minutes.
 * Guarded by `test/infra/fake-timers.spec.ts`.
 */
const FAKE_TIMERS = {
  toFake: [
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    "setImmediate",
    "clearImmediate",
    "Date",
  ],
} as const;

const createProject = (
  name: string,
  include: string[],
  setupFile: string,
  passWithNoTests = false
) => ({
  // .swcrc targets commonjs (build); Vitest needs ESM output.
  plugins: [swc.vite({ module: { type: "es6" } })],
  resolve: { alias },
  test: {
    environment: "node" as const,
    fakeTimers: { toFake: [...FAKE_TIMERS.toFake] },
    globals: false,
    include,
    name,
    passWithNoTests,
    setupFiles: [setupFile],
  },
});

export default defineConfig({
  test: {
    coverage: {
      exclude: [
        "src/cli/events-redrive.ts",
        "src/main.ts",
        "src/main.worker.ts",
        "src/**/*.spec.ts",
        "src/**/*.int-spec.ts",
        "src/shared/infra/database/prisma/generated/**",
      ],
      include: ["src/**/*.ts"],
      provider: "v8",
      reporter: ["text", "lcov"],
      thresholds: {
        "src/shared/core/**": {
          branches: 100,
          functions: 100,
          lines: 100,
          statements: 100,
        },
      },
    },
    projects: [
      createProject(
        "unit",
        [
          "src/**/*.spec.ts",
          "test/architecture/**/*.spec.ts",
          "test/factories/**/*.spec.ts",
          "test/fakes/**/*.spec.ts",
          "test/infra/**/*.spec.ts",
          "test/scripts/**/*.spec.ts",
          "test/support/**/*.spec.ts",
        ],
        "./test/setup-unit.ts"
      ),
      createProject(
        "int",
        ["src/**/*.int-spec.ts"],
        "./test/setup-int.ts",
        true
      ),
      createProject("e2e", ["test/**/*.e2e-spec.ts"], "./test/setup-e2e.ts"),
    ],
  },
});
