// ALLOWED: the Kafka client lives in src/shared/infra/messaging/ (ADR-0004).
import type { KafkaJS } from "@confluentinc/kafka-javascript";

export type KafkaClient = KafkaJS.Kafka;
