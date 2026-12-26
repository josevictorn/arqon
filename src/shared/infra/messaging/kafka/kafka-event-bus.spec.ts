import { KafkaJS } from "@confluentinc/kafka-javascript";
import { describe, expect, it, vi } from "vitest";
import {
  EventBusClosedError,
  type OutboundMessage,
} from "@/shared/application/gateways/event-bus.gateway";
import { KafkaEventBus, SHUTDOWN_FLUSH_TIMEOUT_MS } from "./kafka-event-bus";
import { KafkaTopicNaming } from "./kafka-topic-naming";

type SendRecord = Parameters<KafkaJS.Producer["send"]>[0];

/** Producer double: `send` answers by physical topic, in call order. */
const fakeKafka = (
  answer: (record: SendRecord) => Promise<KafkaJS.RecordMetadata[]>
) => {
  const calls: string[] = [];
  const producer = {
    connect: vi.fn(() => {
      calls.push("connect");
      return Promise.resolve();
    }),
    disconnect: vi.fn(() => {
      calls.push("disconnect");
      return Promise.resolve();
    }),
    flush: vi.fn(() => {
      calls.push("flush");
      return Promise.resolve();
    }),
    send: vi.fn(answer),
  };
  const config: KafkaJS.ProducerConstructorConfig[] = [];
  const kafka = {
    producer: (producerConfig: KafkaJS.ProducerConstructorConfig) => {
      config.push(producerConfig);
      return producer;
    },
  } as unknown as KafkaJS.Kafka;
  return { calls, config, kafka, producer };
};

const delivered = (
  record: SendRecord,
  partition: number,
  offset: number
): KafkaJS.RecordMetadata[] => [
  {
    baseOffset: String(offset),
    errorCode: 0,
    partition,
    topicName: record.topic,
  },
];

const message = (topic: string, key = "agg-1"): OutboundMessage => ({
  headers: { "x-event-name": topic },
  key,
  topic,
  value: new TextEncoder().encode(`value of ${topic}`),
});

const connectedBus = async (
  answer: (record: SendRecord) => Promise<KafkaJS.RecordMetadata[]>
) => {
  const fake = fakeKafka(answer);
  const bus = new KafkaEventBus(
    fake.kafka,
    { "enable.idempotence": true },
    new KafkaTopicNaming("p.")
  );
  await bus.onModuleInit();
  return { bus, ...fake };
};

describe("KafkaEventBus", () => {
  it("creates its producer with the injected config", async () => {
    const { config } = await connectedBus(async (r) => delivered(r, 0, 0));

    expect(config).toEqual([{ "enable.idempotence": true }]);
  });

  it("refuses to publish before connecting and after shutdown", async () => {
    const fake = fakeKafka(async (r) => delivered(r, 0, 0));
    const bus = new KafkaEventBus(fake.kafka, {}, new KafkaTopicNaming(""));

    await expect(bus.publish([message("a.b.c.v1")])).rejects.toBeInstanceOf(
      EventBusClosedError
    );

    await bus.onModuleInit();
    await bus.onApplicationShutdown();

    await expect(bus.publish([message("a.b.c.v1")])).rejects.toBeInstanceOf(
      EventBusClosedError
    );
    expect(fake.producer.send).not.toHaveBeenCalled();
  });

  it("sends one record per message to the physical topic, as bytes with the headers", async () => {
    const { bus, producer } = await connectedBus(async (r) =>
      delivered(r, 1, 7)
    );
    const outbound = message("a.b.c.v1");

    await bus.publish([outbound]);

    const [record] = producer.send.mock.calls[0] ?? [];
    expect(record?.topic).toBe("p.a.b.c.v1");
    const [sent] = record?.messages ?? [];
    expect(sent?.key).toBe("agg-1");
    expect(sent?.headers).toEqual(outbound.headers);
    expect(Buffer.isBuffer(sent?.value)).toBe(true);
    expect(sent?.value?.toString()).toBe("value of a.b.c.v1");
  });

  it("returns one result per message, in order, without rejecting on a failed delivery", async () => {
    const timeout = new KafkaJS.KafkaJSError("Message timed out", {
      code: KafkaJS.ErrorCodes.ERR__MSG_TIMED_OUT,
    });
    const { bus } = await connectedBus((record) =>
      record.topic === "p.missing.v1"
        ? Promise.reject(timeout)
        : Promise.resolve(delivered(record, 2, 41))
    );

    const results = await bus.publish([
      message("ok.v1"),
      message("missing.v1"),
      message("ok.v1"),
    ]);

    expect(results).toEqual([
      { offset: "41", partition: 2, status: "delivered", topic: "ok.v1" },
      { error: timeout, status: "failed", topic: "missing.v1" },
      { offset: "41", partition: 2, status: "delivered", topic: "ok.v1" },
    ]);
  });

  it("wraps a non-Error rejection", async () => {
    const { bus } = await connectedBus(() => Promise.reject("boom"));

    const [result] = await bus.publish([message("a.v1")]);

    expect(result?.status === "failed" && result.error.message).toBe("boom");
  });

  it("rethrows an invalid-argument error of the library (programming error)", async () => {
    const invalid = new KafkaJS.KafkaJSError("bad key", {
      code: KafkaJS.ErrorCodes.ERR__INVALID_ARG,
    });
    const { bus } = await connectedBus(() => Promise.reject(invalid));

    await expect(bus.publish([message("a.v1")])).rejects.toBe(invalid);
  });

  it("turns a not-connected producer into EventBusClosedError", async () => {
    const { bus } = await connectedBus(() =>
      Promise.reject(
        new KafkaJS.KafkaJSError("Cannot send without awaiting connect()", {
          code: KafkaJS.ErrorCodes.ERR__STATE,
        })
      )
    );

    await expect(bus.publish([message("a.v1")])).rejects.toBeInstanceOf(
      EventBusClosedError
    );
  });

  it("validates every topic before producing anything", async () => {
    const { bus, producer } = await connectedBus(async (r) =>
      delivered(r, 0, 0)
    );

    await expect(
      bus.publish([message("a.v1"), message("not valid")])
    ).rejects.toBeInstanceOf(RangeError);
    expect(producer.send).not.toHaveBeenCalled();
  });

  it("flushes and then disconnects on shutdown, once", async () => {
    const { bus, calls, producer } = await connectedBus(async (r) =>
      delivered(r, 0, 0)
    );

    await bus.onApplicationShutdown();
    await bus.onApplicationShutdown();

    expect(calls).toEqual(["connect", "flush", "disconnect"]);
    expect(producer.flush).toHaveBeenCalledWith({
      timeout: SHUTDOWN_FLUSH_TIMEOUT_MS,
    });
  });

  it("disconnects even when the flush fails", async () => {
    const { bus, producer } = await connectedBus(async (r) =>
      delivered(r, 0, 0)
    );
    producer.flush.mockRejectedValueOnce(new Error("flush timed out"));

    await expect(bus.onApplicationShutdown()).rejects.toThrow(
      "flush timed out"
    );
    expect(producer.disconnect).toHaveBeenCalledOnce();
  });

  it("does nothing on shutdown when it never connected", async () => {
    const fake = fakeKafka(async (r) => delivered(r, 0, 0));
    const bus = new KafkaEventBus(fake.kafka, {}, new KafkaTopicNaming(""));

    await bus.onApplicationShutdown();

    expect(fake.calls).toEqual([]);
  });
});
