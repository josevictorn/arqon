import { describe, expect, it } from "vitest";
import { EnvService } from "@/shared/infra/config/env.service";
import { MetricsRegistry, metricsPrefixOf } from "./metrics-registry";

const PREFIXED_CPU = /^acme_cloud_process_cpu_user_seconds_total \d/mu;
const UNPREFIXED_CPU = /^process_cpu_user_seconds_total/mu;

const envWithSlug = (slug: string): EnvService =>
  ({ get: () => slug }) as unknown as EnvService;

describe("metricsPrefixOf", () => {
  it.each([
    ["acme", "acme_"],
    ["acme-cloud", "acme_cloud_"],
    ["a-b-c", "a_b_c_"],
  ])("%s → %s", (slug, prefix) => {
    expect(metricsPrefixOf(slug)).toBe(prefix);
  });
});

describe("MetricsRegistry", () => {
  it("exposes the default metrics with the APP_SLUG prefix", async () => {
    const metrics = new MetricsRegistry(envWithSlug("acme-cloud"));

    const text = await metrics.metrics();

    expect(metrics.prefix).toBe("acme_cloud_");
    expect(text).toMatch(PREFIXED_CPU);
    expect(text).not.toMatch(UNPREFIXED_CPU);
  });

  it("gives each app its own registry (no 'already registered')", async () => {
    const first = new MetricsRegistry(envWithSlug("acme"));
    const second = new MetricsRegistry(envWithSlug("acme"));

    expect(first.registry).not.toBe(second.registry);
    await expect(second.metrics()).resolves.toContain(
      "acme_process_cpu_user_seconds_total"
    );
  });
});
