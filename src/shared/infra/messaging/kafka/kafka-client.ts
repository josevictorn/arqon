import { KafkaJS } from "@confluentinc/kafka-javascript";
import type pino from "pino";
import type { EnvService } from "@/shared/infra/config/env.service";
import { createKafkaLogger } from "./kafka-logger.adapter";

/** The `KafkaJS.Kafka` of the process: the factory of producers and admins. */
export const KAFKA_CLIENT = Symbol("KAFKA_CLIENT");

/**
 * Producer settings of `librdkafka` (native keys, merged over the `kafkaJS`
 * block by the library). Tests override the token to shorten timeouts.
 */
export const KAFKA_PRODUCER_CONFIG = Symbol("KAFKA_PRODUCER_CONFIG");

export type KafkaProducerConfig = KafkaJS.ProducerConstructorConfig;

/**
 * - `enable.idempotence`: no duplicates on retry and order per partition kept
 *   (implies `acks=all` and at most 5 in-flight requests per connection);
 * - `compression.type`: `lz4`;
 * - `allow.auto.create.topics`: off (the producer default of `librdkafka` is
 *   on). Topics come from `KafkaTopicAdmin.ensureTopics`, with the configured
 *   partitions, never from a first publish.
 */
export const DEFAULT_KAFKA_PRODUCER_CONFIG: KafkaProducerConfig = {
  "allow.auto.create.topics": false,
  "compression.type": "lz4",
  "enable.idempotence": true,
};

export const createKafkaClient = (
  env: EnvService,
  logger: pino.Logger
): KafkaJS.Kafka =>
  new KafkaJS.Kafka({
    kafkaJS: {
      brokers: [...env.get("KAFKA_BROKERS")],
      clientId: env.get("KAFKA_CLIENT_ID"),
      logger: createKafkaLogger(logger),
    },
  });
