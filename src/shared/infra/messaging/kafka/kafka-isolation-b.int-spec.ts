import { describeKafkaIsolationProbe } from "@/test/support/kafka-isolation-probe";

// T4.01a: runs in parallel with kafka-isolation-a.int-spec.ts, publishing to
// the same logical topic; each file must see only its own messages.
describeKafkaIsolationProbe("file b", 3);
