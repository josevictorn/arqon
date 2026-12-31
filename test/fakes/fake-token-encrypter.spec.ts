import { describeTokenEncrypterGatewayContract } from "@/test/contracts/token-encrypter-gateway.contract";
import { ManualClock } from "./fake-clock";
import { FakeTokenEncrypter } from "./fake-token-encrypter";

describeTokenEncrypterGatewayContract("FakeTokenEncrypter", () => {
  const clock = new ManualClock();
  return {
    advance: (ms) => clock.advance(ms),
    gateway: new FakeTokenEncrypter(clock.now),
  };
});
