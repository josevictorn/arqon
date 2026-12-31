import { describePasswordHasherGatewayContract } from "@/test/contracts/password-hasher-gateway.contract";
import { FakePasswordHasher } from "./fake-password-hasher";

describePasswordHasherGatewayContract(
  "FakePasswordHasher",
  () => new FakePasswordHasher()
);
