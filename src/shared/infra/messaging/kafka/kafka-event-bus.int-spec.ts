import { randomUUID } from "node:crypto";
import type { KafkaJS } from "@confluentinc/kafka-javascript";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  EventBusGateway,
  type OutboundMessage,
} from "@/shared/application/gateways/event-bus.gateway";
import { EnvModule } from "@/shared/infra/config/env.module";
import {
  createTestKafkaClient,
  getTestKafkaTopicPrefix,
  isolateKafkaTopics,
  listTestKafkaTopics,
} from "@/test/support/kafka";
import { KafkaModule } from "./kafka.module";
import {
  DEFAULT_KAFKA_PRODUCER_CONFIG,
  KAFKA_PRODUCER_CONFIG,
} from "./kafka-client";
import { KafkaTopicAdmin } from "./kafka-topic-admin";
import { KafkaTopicNaming } from "./kafka-topic-naming";

/** A missing topic fails after this, instead of the 5 min default. */
const MESSAGE_TIMEOUT_MS = 3000;
const CONSUME_TIMEOUT_MS = 30_000;

const ORDERED_TOPIC = "it.kafka.ordered.v1";
const PRESENT_TOPIC = "it.kafka.present.v1";
const ABSENT_TOPIC = "it.kafka.absent.v1";

const encode = (text: string) => new TextEncoder().encode(text);

interface Consumed {
  headers: Record<string, string>;
  key: string;
  offset: string;
  partition: number;
  value: string;
}

/** Reads `count` messages of `topic` from the beginning with a raw consumer. */
const consume = async (topic: string, count: number): Promise<Consumed[]> => {
  const consumer = createTestKafkaClient().consumer({
    kafkaJS: { fromBeginning: true, groupId: `test-${randomUUID()}` },
  });
  const received: Consumed[] = [];
  await consumer.connect();
  try {
    await consumer.subscribe({ topics: [topic] });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Got ${received.length}/${count} messages`)),
        CONSUME_TIMEOUT_MS
      );
      consumer
        .run({
          eachMessage: ({ message, partition }: KafkaJS.EachMessagePayload) => {
            received.push({
              headers: Object.fromEntries(
                Object.entries(message.headers ?? {}).map(([name, value]) => [
                  name,
                  String(value),
                ])
              ),
              key: String(message.key),
              offset: message.offset,
              partition,
              value: String(message.value),
            });
            if (received.length >= count) {
              clearTimeout(timer);
              resolve();
            }
            return Promise.resolve();
          },
        })
        .catch(reject);
    });
  } finally {
    await consumer.disconnect();
  }
  return received;
};

describe("KafkaEventBus (int)", () => {
  isolateKafkaTopics();

  let moduleRef: TestingModule;
  let bus: EventBusGateway;
  let naming: KafkaTopicNaming;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [EnvModule, KafkaModule],
    })
      .overrideProvider(KAFKA_PRODUCER_CONFIG)
      .useValue({
        ...DEFAULT_KAFKA_PRODUCER_CONFIG,
        "message.timeout.ms": MESSAGE_TIMEOUT_MS,
      })
      .compile();
    await moduleRef.init();
    bus = moduleRef.get(EventBusGateway);
    naming = moduleRef.get(KafkaTopicNaming);
    await moduleRef
      .get(KafkaTopicAdmin)
      .ensureTopics([ORDERED_TOPIC, PRESENT_TOPIC]);
  });

  afterAll(async () => {
    await moduleRef?.close();
  });

  it("publishes under this file's prefix", () => {
    expect(naming.prefix).toBe(getTestKafkaTopicPrefix());
  });

  it("keeps messages with the same key on one partition, in order, with key and headers", async () => {
    const messages: OutboundMessage[] = [1, 2, 3].map((sequence) => ({
      headers: { "x-sequence": String(sequence), "x-source": "int" },
      key: "aggregate-42",
      topic: ORDERED_TOPIC,
      value: encode(`event ${sequence}`),
    }));

    const results = await bus.publish(messages);

    expect(results.map((result) => result.status)).toEqual([
      "delivered",
      "delivered",
      "delivered",
    ]);
    const delivered = results.flatMap((result) =>
      result.status === "delivered" ? [result] : []
    );
    expect(new Set(delivered.map((result) => result.partition)).size).toBe(1);
    const offsets = delivered.map((result) => Number(result.offset));
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));

    const consumed = await consume(naming.physical(ORDERED_TOPIC), 3);

    expect(consumed.map(({ value }) => value)).toEqual([
      "event 1",
      "event 2",
      "event 3",
    ]);
    expect(consumed.every(({ key }) => key === "aggregate-42")).toBe(true);
    expect(consumed.map(({ partition }) => partition)).toEqual(
      delivered.map(({ partition }) => partition)
    );
    expect(consumed.map(({ headers }) => headers)).toEqual(
      messages.map(({ headers }) => headers)
    );
  });

  it(
    "reports a failed delivery for that message only, without rejecting",
    async () => {
      const results = await bus.publish(
        [PRESENT_TOPIC, ABSENT_TOPIC, PRESENT_TOPIC].map((topic) => ({
          headers: {},
          key: "k",
          topic,
          value: encode(topic),
        }))
      );

      expect(results.map(({ status, topic }) => [status, topic])).toEqual([
        ["delivered", PRESENT_TOPIC],
        ["failed", ABSENT_TOPIC],
        ["delivered", PRESENT_TOPIC],
      ]);
      expect(
        results[1]?.status === "failed" && results[1].error
      ).toBeInstanceOf(Error);
      // allow.auto.create.topics=false: publishing never creates a topic.
      await expect(
        listTestKafkaTopics(naming.physical(ABSENT_TOPIC))
      ).resolves.toEqual([]);
    },
    MESSAGE_TIMEOUT_MS * 5
  );
});
