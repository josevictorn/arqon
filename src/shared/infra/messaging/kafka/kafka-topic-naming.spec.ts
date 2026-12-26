import { describe, expect, it } from "vitest";
import {
  KAFKA_MAX_TOPIC_NAME_LENGTH,
  KafkaTopicNaming,
} from "./kafka-topic-naming";

describe("KafkaTopicNaming", () => {
  it("keeps the logical name without a prefix", () => {
    const naming = new KafkaTopicNaming("");

    expect(naming.physical("iam.user.created.v1")).toBe("iam.user.created.v1");
    expect(naming.dlq("iam.user.created.v1")).toBe("iam.user.created.v1.dlq");
  });

  it("prefixes the topic and its DLQ", () => {
    const naming = new KafkaTopicNaming("test.3.0f9c.");

    expect(naming.prefix).toBe("test.3.0f9c.");
    expect(naming.physical("iam.user.created.v1")).toBe(
      "test.3.0f9c.iam.user.created.v1"
    );
    expect(naming.dlq("iam.user.created.v1")).toBe(
      "test.3.0f9c.iam.user.created.v1.dlq"
    );
  });

  it.each(["", ".", "..", "with space", "a/b", "ação"])(
    "rejects the logical topic %j",
    (topic) => {
      expect(() => new KafkaTopicNaming("p.").physical(topic)).toThrow(
        RangeError
      );
    }
  );

  it.each(["with space.", "a/b.", "ação."])(
    "rejects the prefix %j",
    (prefix) => {
      expect(() => new KafkaTopicNaming(prefix)).toThrow(RangeError);
    }
  );

  it("accepts a name of exactly the Kafka limit and rejects a longer one", () => {
    const naming = new KafkaTopicNaming("p.");
    const fits = "x".repeat(KAFKA_MAX_TOPIC_NAME_LENGTH - 2);

    expect(naming.physical(fits)).toHaveLength(KAFKA_MAX_TOPIC_NAME_LENGTH);
    expect(() => naming.physical(`${fits}x`)).toThrow(RangeError);
    // The `.dlq` suffix counts too.
    expect(() => naming.dlq(fits)).toThrow(RangeError);
  });
});
