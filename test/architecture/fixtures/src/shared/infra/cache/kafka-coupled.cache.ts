// VIOLATION kafka-client-isolated: infra outside src/shared/infra/messaging/
// importing the Kafka client (ADR-0004).
import type { KafkaJS } from "@confluentinc/kafka-javascript";

export type CacheInvalidationBus = KafkaJS.Kafka;
