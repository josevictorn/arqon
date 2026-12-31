import { describeCipherGatewayContract } from "@/test/contracts/cipher-gateway.contract";
import { FakeCipher } from "./fake-cipher";

describeCipherGatewayContract("FakeCipher", () => new FakeCipher());
