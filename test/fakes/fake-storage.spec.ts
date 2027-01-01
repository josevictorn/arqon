import { describeStorageGatewayContract } from "@/test/contracts/storage-gateway.contract";
import { ManualClock } from "./fake-clock";
import { FakeStorage } from "./fake-storage";

describeStorageGatewayContract("FakeStorage", () => {
  const clock = new ManualClock();
  const storage = new FakeStorage(clock.now);
  return {
    expire: (seconds) => {
      clock.advance(seconds * 1000);
      return Promise.resolve();
    },
    newKey: () => "avatars/user/file.png",
    storage,
    upload: (url, file) => storage.upload(url, file),
  };
});
