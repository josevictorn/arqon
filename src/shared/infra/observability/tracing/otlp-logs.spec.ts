import { describe, expect, it } from "vitest";
import { isOtlpLogsEnabled } from "./otlp-logs";

describe("isOtlpLogsEnabled (ADR-0034)", () => {
  it.each([
    ["otlp", false, true],
    ["otlp", true, false],
    ["none", false, false],
    ["none", true, false],
  ] as const)(
    "OTEL_LOGS_EXPORTER=%s, OTEL_SDK_DISABLED=%s → %s",
    (exporter, sdkDisabled, enabled) => {
      expect(
        isOtlpLogsEnabled({
          OTEL_LOGS_EXPORTER: exporter,
          OTEL_SDK_DISABLED: sdkDisabled,
        })
      ).toBe(enabled);
    }
  );
});
