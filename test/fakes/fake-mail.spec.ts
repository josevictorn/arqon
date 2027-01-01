import { describeMailGatewayContract } from "@/test/contracts/mail-gateway.contract";
import { FakeMail } from "./fake-mail";

describeMailGatewayContract("FakeMail", () => {
  const mail = new FakeMail();
  return {
    countOf: (address) => mail.sent.filter(({ to }) => to === address).length,
    mail,
    refuse: (address) => mail.refuse(address),
  };
});
