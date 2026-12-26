import type { KafkaJS } from "@confluentinc/kafka-javascript";
import type pino from "pino";
import {
  sanitizeLogAttributes,
  sanitizeLogMessage,
} from "@/shared/infra/observability/logging/sanitize-log-attributes";

export const KAFKA_CLIENT_LOG_EVENT = "kafka.client.log";

/**
 * Routes the logs of `@confluentinc/kafka-javascript` (and `librdkafka`) to
 * the root Pino logger, instead of the library's default `console` logger.
 * The client is a boundary (ADR-0013): its `warn`/`error` stay, its `info` is
 * chatter about connections and goes out as `debug`. Pino filters the level.
 */
export const createKafkaLogger = (
  logger: pino.Logger,
  namespace = "kafka"
): KafkaJS.Logger => {
  const write =
    (level: "debug" | "warn" | "error") =>
    (message: string, extra?: object): void => {
      logger[level](
        {
          event: KAFKA_CLIENT_LOG_EVENT,
          kafka: sanitizeLogAttributes({ ...extra, namespace }),
        },
        sanitizeLogMessage(message)
      );
    };
  return {
    debug: write("debug"),
    error: write("error"),
    info: write("debug"),
    namespace: (child: string) =>
      createKafkaLogger(logger, `${namespace}.${child}`),
    // The level is Pino's (`LOG_LEVEL`), not the library's.
    setLogLevel: () => undefined,
    warn: write("warn"),
  };
};
