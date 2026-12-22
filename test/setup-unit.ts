import "reflect-metadata";
import { seedFakerPerTest } from "@/test/support/faker-seed";

// Unit tests are 100% in-memory (see docs/architecture/10-testing.md).
// T3.11: `@faker-js/faker` seeded from the test name (deterministic data).
seedFakerPerTest();
