import pino from "pino";
import { describe, expect, it } from "vitest";
import { MAX_LOG_STRING_LENGTH } from "@/shared/infra/observability/logging/sanitize-log-attributes";
import {
  createKafkaLogger,
  KAFKA_CLIENT_LOG_EVENT,
} from "./kafka-logger.adapter";

const capture = () => {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    { level: "debug" },
    {
      write: (line: string) => {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      },
    }
  );
  return { lines, logger };
};

describe("createKafkaLogger", () => {
  it("writes warn and error as is and info as debug, with the kafka event", () => {
    const { lines, logger } = capture();
    const kafkaLogger = createKafkaLogger(logger);

    kafkaLogger.info("Producer connected", { fac: "CONNECT" });
    kafkaLogger.warn("Broker down");
    kafkaLogger.error("Fatal", { code: -195 });
    kafkaLogger.debug("Chatter");

    expect(lines.map(({ level, msg }) => [level, msg])).toEqual([
      [pino.levels.values.debug, "Producer connected"],
      [pino.levels.values.warn, "Broker down"],
      [pino.levels.values.error, "Fatal"],
      [pino.levels.values.debug, "Chatter"],
    ]);
    expect(lines[0]).toMatchObject({
      event: KAFKA_CLIENT_LOG_EVENT,
      kafka: { fac: "CONNECT", namespace: "kafka" },
    });
  });

  it("names child namespaces and keeps Pino's level (setLogLevel is a no-op)", () => {
    const { lines, logger } = capture();
    const child = createKafkaLogger(logger).namespace("producer");

    child.setLogLevel(0);
    child.warn("x".repeat(MAX_LOG_STRING_LENGTH + 10));

    expect(lines[0]).toMatchObject({ kafka: { namespace: "kafka.producer" } });
    expect(lines[0]?.msg).toHaveLength(MAX_LOG_STRING_LENGTH);
  });
});
