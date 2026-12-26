import { setTimeout as sleep } from "node:timers/promises";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventBusGateway } from "@/shared/application/gateways/event-bus.gateway";
import { EnvModule } from "@/shared/infra/config/env.module";
import { KafkaModule } from "@/shared/infra/messaging/kafka/kafka.module";
import { KafkaTopicAdmin } from "@/shared/infra/messaging/kafka/kafka-topic-admin";
import { KafkaTopicNaming } from "@/shared/infra/messaging/kafka/kafka-topic-naming";
import {
  countKafkaMessages,
  createTestKafkaTopicPrefix,
  dropTestKafkaTopics,
  getTestKafkaTopicPrefix,
  isolateKafkaTopics,
  listTestKafkaTopics,
  withKafkaAdmin,
} from "./kafka";

/** The same logical topic in every file that runs the probe. */
const SHARED_TOPIC = "isolation.probe.published.v1";
/** Keeps both files' topics alive at the same time when they run in parallel. */
const HOLD_MS = 500;
const TEST_PREFIX = /^test\.\d+\.[0-9a-f]{32}\.$/u;

/**
 * Proof of the per-file Kafka isolation (T4.01a): every file that calls it
 * publishes `count` messages to the **same** logical topic and must find
 * exactly its own `count` there. Sharing a physical topic with another file
 * (in parallel or from an earlier run) changes the count and fails the test.
 */
export const describeKafkaIsolationProbe = (
  label: string,
  count: number
): void => {
  describe(`per-file Kafka isolation (${label})`, () => {
    isolateKafkaTopics();

    let moduleRef: TestingModule;

    beforeAll(async () => {
      moduleRef = await Test.createTestingModule({
        imports: [EnvModule, KafkaModule],
      }).compile();
      await moduleRef.init();
    });

    afterAll(async () => {
      await moduleRef?.close();
    });

    it("names the topics under this file's own prefix", () => {
      const prefix = getTestKafkaTopicPrefix();

      expect(prefix).toMatch(TEST_PREFIX);
      expect(moduleRef.get(KafkaTopicNaming).physical(SHARED_TOPIC)).toBe(
        `${prefix}${SHARED_TOPIC}`
      );
    });

    it("publishes to the shared logical topic and sees only its own messages", async () => {
      await moduleRef.get(KafkaTopicAdmin).ensureTopics([SHARED_TOPIC]);

      const results = await moduleRef.get(EventBusGateway).publish(
        Array.from({ length: count }, (_, index) => ({
          headers: { "x-probe": label },
          key: `probe-${index}`,
          topic: SHARED_TOPIC,
          value: new TextEncoder().encode(label),
        }))
      );
      await sleep(HOLD_MS);

      expect(results.every((result) => result.status === "delivered")).toBe(
        true
      );
      await expect(
        countKafkaMessages(`${getTestKafkaTopicPrefix()}${SHARED_TOPIC}`)
      ).resolves.toBe(count);
    });

    it("the teardown deletes every topic of a prefix and nothing else", async () => {
      const scratch = createTestKafkaTopicPrefix();
      await withKafkaAdmin((admin) =>
        admin.createTopics({
          topics: [`${scratch}a.v1`, `${scratch}b.v1`].map((topic) => ({
            numPartitions: 1,
            topic,
          })),
        })
      );
      expect(await listTestKafkaTopics(scratch)).toHaveLength(2);

      await dropTestKafkaTopics(scratch);

      await expect(listTestKafkaTopics(scratch)).resolves.toEqual([]);
      // This file's own topics are untouched.
      await expect(
        listTestKafkaTopics(getTestKafkaTopicPrefix())
      ).resolves.not.toEqual([]);
    });
  });
};
