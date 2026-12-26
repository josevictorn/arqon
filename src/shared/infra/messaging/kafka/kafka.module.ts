import { Global, Module } from "@nestjs/common";
import type pino from "pino";
import { EventBusGateway } from "@/shared/application/gateways/event-bus.gateway";
import { EnvService } from "@/shared/infra/config/env.service";
import {
  ROOT_LOGGER,
  RootLoggerModule,
} from "@/shared/infra/observability/logging/root-logger";
import {
  createKafkaClient,
  DEFAULT_KAFKA_PRODUCER_CONFIG,
  KAFKA_CLIENT,
  KAFKA_PRODUCER_CONFIG,
} from "./kafka-client";
import { KafkaEventBus } from "./kafka-event-bus";
import { KafkaTopicAdmin } from "./kafka-topic-admin";
import { KafkaTopicNaming } from "./kafka-topic-naming";

/**
 * Kafka (T4.01a, ADR-0004): the producer behind `EventBusGateway`, the topic
 * admin and the physical topic naming. Needs `EnvModule`. Not imported by
 * the `AppModule`: the API boots without a broker; the `WorkersModule`
 * (T4.03a) imports it.
 */
@Global()
@Module({
  exports: [EventBusGateway, KAFKA_CLIENT, KafkaTopicAdmin, KafkaTopicNaming],
  imports: [RootLoggerModule],
  providers: [
    {
      inject: [EnvService, ROOT_LOGGER],
      provide: KAFKA_CLIENT,
      useFactory: (env: EnvService, logger: pino.Logger) =>
        createKafkaClient(env, logger),
    },
    { provide: KAFKA_PRODUCER_CONFIG, useValue: DEFAULT_KAFKA_PRODUCER_CONFIG },
    {
      inject: [EnvService],
      provide: KafkaTopicNaming,
      useFactory: (env: EnvService) =>
        new KafkaTopicNaming(env.get("KAFKA_TOPIC_PREFIX")),
    },
    { provide: EventBusGateway, useClass: KafkaEventBus },
    KafkaTopicAdmin,
  ],
})
export class KafkaModule {}
