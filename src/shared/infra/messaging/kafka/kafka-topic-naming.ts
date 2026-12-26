/** Kafka's own limit on a topic name. */
export const KAFKA_MAX_TOPIC_NAME_LENGTH = 249;
/** Dead-letter topic of `<topic>` is `<topic>.dlq` (ADR-0037). */
export const DLQ_SUFFIX = ".dlq";

/** Characters Kafka accepts in a topic name. */
const TOPIC_NAME_PATTERN = /^[A-Za-z0-9._-]+$/u;

/**
 * The **only** place that turns a logical topic (`iam.user.created.v1`) into
 * the physical one (`${KAFKA_TOPIC_PREFIX}iam.user.created.v1`, T4.01a).
 * Producer, consumer, DLQ, admin and the Schema Registry subject all go
 * through it, so a prefix separates environments sharing one cluster and
 * isolates the test files.
 */
export class KafkaTopicNaming {
  readonly prefix: string;

  constructor(prefix: string) {
    if (prefix !== "" && !TOPIC_NAME_PATTERN.test(prefix)) {
      throw new RangeError(`Invalid Kafka topic prefix "${prefix}".`);
    }
    this.prefix = prefix;
  }

  /**
   * `${prefix}${logicalTopic}`.
   * @throws RangeError when the name is not a valid Kafka topic name.
   */
  physical(logicalTopic: string): string {
    if (
      !TOPIC_NAME_PATTERN.test(logicalTopic) ||
      logicalTopic === "." ||
      logicalTopic === ".."
    ) {
      throw new RangeError(`Invalid logical Kafka topic "${logicalTopic}".`);
    }
    const name = `${this.prefix}${logicalTopic}`;
    if (name.length > KAFKA_MAX_TOPIC_NAME_LENGTH) {
      throw new RangeError(
        `Kafka topic "${name}" exceeds ${KAFKA_MAX_TOPIC_NAME_LENGTH} characters.`
      );
    }
    return name;
  }

  /** Physical name of the dead-letter topic of `logicalTopic`. */
  dlq(logicalTopic: string): string {
    return this.physical(`${logicalTopic}${DLQ_SUFFIX}`);
  }
}
