import { describeIsolationProbe } from "@/test/support/isolation-probe";

// T3.11: runs in parallel with test/isolation-a.e2e-spec.ts, writing the same
// row, document and key; each file must see only its own data.
describeIsolationProbe("file b");
