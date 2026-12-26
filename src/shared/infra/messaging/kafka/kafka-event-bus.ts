import { KafkaJS } from "@confluentinc/kafka-javascript";
import {
  Inject,
  Injectable,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import {
  EventBusClosedError,
  EventBusGateway,
  type OutboundMessage,
  type PublishResult,
} from "@/shared/application/gateways/event-bus.gateway";
import {
  KAFKA_CLIENT,
  KAFKA_PRODUCER_CONFIG,
  type KafkaProducerConfig,
} from "./kafka-client";
import { KafkaTopicNaming } from "./kafka-topic-naming";

/** Upper bound of the `flush` on shutdown, inside the graceful shutdown. */
export const SHUTDOWN_FLUSH_TIMEOUT_MS = 5000;

type ProducerState = "idle" | "connected" | "closed";

type Delivery = PromiseSettledResult<KafkaJS.RecordMetadata[]>;

const toError = (reason: unknown): Error =>
  reason instanceof Error ? reason : new Error(String(reason));

/** Errors of the call itself (bad argument, producer not connected). */
const programmingErrorOf = (deliveries: Delivery[]): Error | undefined => {
  for (const delivery of deliveries) {
    if (
      delivery.status === "rejected" &&
      delivery.reason instanceof KafkaJS.KafkaJSError
    ) {
      if (delivery.reason.code === KafkaJS.ErrorCodes.ERR__STATE) {
        return new EventBusClosedError();
      }
      if (delivery.reason.code === KafkaJS.ErrorCodes.ERR__INVALID_ARG) {
        return delivery.reason;
      }
    }
  }
  return undefined;
};

/**
 * `EventBusGateway` over one idempotent Kafka producer per process (T4.01a,
 * ADR-0004). Connects on module init; on shutdown flushes what is still in
 * flight and disconnects.
 *
 * Each message is its own `send`, all started before the first `await`: the
 * library enqueues them synchronously in that order (order per partition is
 * kept by the idempotent producer) and each one settles with its own
 * delivery report, so one failure does not hide the others.
 */
@Injectable()
export class KafkaEventBus
  extends EventBusGateway
  implements OnModuleInit, OnApplicationShutdown
{
  private readonly producer: KafkaJS.Producer;
  private state: ProducerState = "idle";

  constructor(
    @Inject(KAFKA_CLIENT) kafka: KafkaJS.Kafka,
    @Inject(KAFKA_PRODUCER_CONFIG) config: KafkaProducerConfig,
    private readonly naming: KafkaTopicNaming
  ) {
    super();
    this.producer = kafka.producer(config);
  }

  async onModuleInit(): Promise<void> {
    await this.producer.connect();
    this.state = "connected";
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.state !== "connected") {
      return;
    }
    this.state = "closed";
    try {
      await this.producer.flush({ timeout: SHUTDOWN_FLUSH_TIMEOUT_MS });
    } finally {
      await this.producer.disconnect();
    }
  }

  async publish(
    messages: readonly OutboundMessage[]
  ): Promise<readonly PublishResult[]> {
    if (this.state !== "connected") {
      throw new EventBusClosedError();
    }
    // Every name is validated before anything is produced.
    const records = messages.map((message) => ({
      messages: [
        {
          headers: { ...message.headers },
          key: message.key,
          value: Buffer.from(
            message.value.buffer,
            message.value.byteOffset,
            message.value.byteLength
          ),
        },
      ],
      topic: this.naming.physical(message.topic),
    }));
    const deliveries = await Promise.allSettled(
      records.map((record) => this.producer.send(record))
    );
    const programmingError = programmingErrorOf(deliveries);
    if (programmingError) {
      throw programmingError;
    }
    return deliveries.map((delivery, index): PublishResult => {
      const topic = messages[index]?.topic ?? "";
      if (delivery.status === "rejected") {
        return { error: toError(delivery.reason), status: "failed", topic };
      }
      const [metadata] = delivery.value;
      return {
        offset: String(metadata?.baseOffset ?? metadata?.offset ?? ""),
        partition: metadata?.partition ?? -1,
        status: "delivered",
        topic,
      };
    });
  }
}
