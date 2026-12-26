import { randomUUID } from "node:crypto";
import { KafkaJS } from "@confluentinc/kafka-javascript";
import { afterAll, beforeAll } from "vitest";

/**
 * Per-file Kafka isolation for `int` and `e2e` tests (T4.01a), **opt-in**:
 * only files that use Kafka call `isolateKafkaTopics()` (and need the
 * `messaging` profile); the others keep running with `core` alone.
 *
 * The file gets its own topic prefix `test.<worker>.<uuid>.`:
 * `KAFKA_TOPIC_PREFIX` points at it while the file runs, so every physical
 * topic (`KafkaTopicNaming`) is `test.<worker>.<uuid>.<logical topic>`, and
 * the topics with that prefix are deleted at the end. Never deletes a topic
 * outside the prefix: the cluster is shared with the other workers.
 */

const requiredBrokers = (): string[] => {
  const value = process.env.KAFKA_BROKERS;
  if (!value) {
    throw new Error("KAFKA_BROKERS is required by the Kafka tests.");
  }
  return value.split(",").map((broker) => broker.trim());
};

/** A raw client for fixtures and inspection, outside the app's DI. */
export const createTestKafkaClient = (): KafkaJS.Kafka =>
  new KafkaJS.Kafka({
    kafkaJS: {
      brokers: requiredBrokers(),
      clientId: "test-support",
      logLevel: KafkaJS.logLevel.NOTHING,
    },
  });

/** Runs `fn` with a short-lived admin client. */
export const withKafkaAdmin = async <T>(
  fn: (admin: KafkaJS.Admin) => Promise<T>
): Promise<T> => {
  const admin = createTestKafkaClient().admin();
  await admin.connect();
  try {
    return await fn(admin);
  } finally {
    await admin.disconnect();
  }
};

/** Every physical topic whose name starts with `prefix`. */
export const listTestKafkaTopics = (prefix: string): Promise<string[]> =>
  withKafkaAdmin(async (admin) =>
    (await admin.listTopics()).filter((topic) => topic.startsWith(prefix))
  );

/** Number of messages written to `topic` (sum of the partitions' high watermarks). */
export const countKafkaMessages = (topic: string): Promise<number> =>
  withKafkaAdmin(async (admin) =>
    (await admin.fetchTopicOffsets(topic)).reduce(
      (total, partition) => total + Number(partition.high),
      0
    )
  );

export const dropTestKafkaTopics = async (prefix: string): Promise<void> => {
  const topics = await listTestKafkaTopics(prefix);
  if (topics.length > 0) {
    await withKafkaAdmin((admin) => admin.deleteTopics({ topics }));
  }
};

const workerId = () =>
  process.env.VITEST_POOL_ID ?? process.env.VITEST_WORKER_ID ?? "0";

export const createTestKafkaTopicPrefix = (): string =>
  `test.${workerId()}.${randomUUID().replaceAll("-", "")}.`;

let current: string | undefined;

/** Topic prefix of the running test file (set by `isolateKafkaTopics()`). */
export const getTestKafkaTopicPrefix = (): string => {
  if (!current) {
    throw new Error(
      "No Kafka topic prefix: call isolateKafkaTopics() at the top of the test file."
    );
  }
  return current;
};

/**
 * Call at the top of a test file, before its own `beforeAll`: points
 * `KAFKA_TOPIC_PREFIX` at a prefix of its own and deletes its topics at the
 * end (hooks run as a stack, so after the file's own `afterAll`).
 */
export const isolateKafkaTopics = (): void => {
  let previous: string | undefined;

  beforeAll(() => {
    previous = process.env.KAFKA_TOPIC_PREFIX;
    current = createTestKafkaTopicPrefix();
    process.env.KAFKA_TOPIC_PREFIX = current;
  });

  afterAll(async () => {
    const prefix = current;
    current = undefined;
    process.env.KAFKA_TOPIC_PREFIX = previous ?? "";
    if (prefix) {
      await dropTestKafkaTopics(prefix);
    }
  });
};
