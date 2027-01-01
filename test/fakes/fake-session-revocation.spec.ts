import { describeSessionRevocationContract } from "@/test/contracts/session-revocation.contract";
import { ManualClock } from "./fake-clock";
import {
  FAKE_REVOCATION_TTL_MS,
  FakeSessionRevocation,
} from "./fake-session-revocation";

describeSessionRevocationContract("FakeSessionRevocation", () => {
  const clock = new ManualClock();
  return {
    expire: () => {
      clock.advance(FAKE_REVOCATION_TTL_MS);
      return Promise.resolve();
    },
    sessions: new FakeSessionRevocation(clock.now),
  };
});
