import { Test, type TestingModule } from "@nestjs/testing";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EnvModule } from "@/shared/infra/config/env.module";
import { ROOT_LOGGER } from "@/shared/infra/observability/logging/root-logger";
import {
  getTestKafkaTopicPrefix,
  isolateKafkaTopics,
  withKafkaAdmin,
} from "@/test/support/kafka";
import { LogCapture } from "@/test/support/log-capture";
import { KafkaModule } from "./kafka.module";
import {
  KAFKA_TOPIC_CONFIG_DIVERGED_EVENT,
  KafkaTopicAdmin,
} from "./kafka-topic-admin";

const partitionsOf = (topics: string[]) =>
  withKafkaAdmin(async (admin) =>
    Object.fromEntries(
      (await admin.fetchTopicMetadata({ topics })).map((topic) => [
        topic.name,
        topic.partitions.length,
      ])
    )
  );

describe("KafkaTopicAdmin (int)", () => {
  isolateKafkaTopics();

  let moduleRef: TestingModule;
  let topicAdmin: KafkaTopicAdmin;
  const capture = new LogCapture();
  let partitions: number;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, KafkaModule],
    })
      .overrideProvider(ROOT_LOGGER)
      .useValue(pino({ level: "warn" }, capture.stream))
      .compile();
    await moduleRef.init();
    topicAdmin = moduleRef.get(KafkaTopicAdmin);
    partitions = Number(process.env.KAFKA_TOPIC_PARTITIONS ?? "3");
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it("creates the prefixed topic and its .dlq with the configured partitions, once", async () => {
    const prefix = getTestKafkaTopicPrefix();
    const topic = `${prefix}x.y.created.v1`;
    const dlq = `${topic}.dlq`;

    const first = await topicAdmin.ensureTopics(["x.y.created.v1"]);

    expect([...first.created].sort()).toEqual([topic, dlq]);
    await expect(partitionsOf([topic, dlq])).resolves.toEqual({
      [dlq]: partitions,
      [topic]: partitions,
    });

    const second = await topicAdmin.ensureTopics(["x.y.created.v1"]);

    expect(second.created).toEqual([]);
    expect(capture.lines).toEqual([]);
  });

  it("does nothing for an empty list", async () => {
    await expect(topicAdmin.ensureTopics([])).resolves.toEqual({ created: [] });
  });

  it("leaves a divergent topic unchanged and warns kafka.topic.config_diverged", async () => {
    const topic = `${getTestKafkaTopicPrefix()}x.y.diverged.v1`;
    await withKafkaAdmin((admin) =>
      admin.createTopics({
        topics: [{ numPartitions: 1, replicationFactor: 1, topic }],
      })
    );
    capture.clear();

    const result = await topicAdmin.ensureTopics(["x.y.diverged.v1"]);

    expect(result.created).toEqual([`${topic}.dlq`]);
    await expect(partitionsOf([topic])).resolves.toEqual({ [topic]: 1 });
    expect(capture.lines).toEqual([
      expect.objectContaining({
        actual: { partitions: 1, replicationFactor: 1 },
        event: KAFKA_TOPIC_CONFIG_DIVERGED_EVENT,
        expected: { partitions, replicationFactor: 1 },
        topic,
      }),
    ]);
  });
});
