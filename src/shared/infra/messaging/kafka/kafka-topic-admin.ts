import type { KafkaJS } from "@confluentinc/kafka-javascript";
import { Inject, Injectable } from "@nestjs/common";
import type pino from "pino";
import { EnvService } from "@/shared/infra/config/env.service";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import { KAFKA_CLIENT } from "./kafka-client";
import { KafkaTopicNaming } from "./kafka-topic-naming";

export const KAFKA_TOPIC_CONFIG_DIVERGED_EVENT = "kafka.topic.config_diverged";

export interface EnsureTopicsResult {
  /** Physical topics this call created (topic and `.dlq`). */
  readonly created: readonly string[];
}

/**
 * Creates the topics the app needs (T4.01a): each logical topic and its
 * `.dlq`, with `KAFKA_TOPIC_PARTITIONS` partitions and
 * `KAFKA_TOPIC_REPLICATION_FACTOR` replicas. Idempotent; never alters an
 * existing topic: a different partition count or replication factor is only
 * a `warn` (`kafka.topic.config_diverged`), since repartitioning breaks the
 * order per key and is an operations decision. T4.02 calls it on boot.
 */
@Injectable()
export class KafkaTopicAdmin {
  constructor(
    @Inject(KAFKA_CLIENT) private readonly kafka: KafkaJS.Kafka,
    private readonly naming: KafkaTopicNaming,
    private readonly env: EnvService,
    @Inject(ROOT_LOGGER) private readonly logger: pino.Logger
  ) {}

  async ensureTopics(
    logicalTopics: readonly string[]
  ): Promise<EnsureTopicsResult> {
    const wanted = [
      ...new Set(
        logicalTopics.flatMap((topic) => [
          this.naming.physical(topic),
          this.naming.dlq(topic),
        ])
      ),
    ];
    if (wanted.length === 0) {
      return { created: [] };
    }
    const admin = this.kafka.admin();
    await admin.connect();
    try {
      const existing = new Set(await admin.listTopics());
      const present = wanted.filter((topic) => existing.has(topic));
      const missing = wanted.filter((topic) => !existing.has(topic));
      if (present.length > 0) {
        this.warnDivergent(await admin.fetchTopicMetadata({ topics: present }));
      }
      if (missing.length > 0) {
        await admin.createTopics({
          topics: missing.map((topic) => ({
            numPartitions: this.env.get("KAFKA_TOPIC_PARTITIONS"),
            replicationFactor: this.env.get("KAFKA_TOPIC_REPLICATION_FACTOR"),
            topic,
          })),
        });
      }
      return { created: missing };
    } finally {
      await admin.disconnect();
    }
  }

  private warnDivergent(metadata: KafkaJS.ITopicMetadata[]): void {
    const partitions = this.env.get("KAFKA_TOPIC_PARTITIONS");
    const replicationFactor = this.env.get("KAFKA_TOPIC_REPLICATION_FACTOR");
    for (const topic of metadata) {
      const actualReplicationFactor = topic.partitions[0]?.replicas.length ?? 0;
      if (
        topic.partitions.length !== partitions ||
        actualReplicationFactor !== replicationFactor
      ) {
        this.logger.warn(
          {
            actual: {
              partitions: topic.partitions.length,
              replicationFactor: actualReplicationFactor,
            },
            event: KAFKA_TOPIC_CONFIG_DIVERGED_EVENT,
            expected: { partitions, replicationFactor },
            topic: topic.name,
          },
          `Kafka topic ${topic.name} differs from the configured partitions/replication; left unchanged`
        );
      }
    }
  }
}
