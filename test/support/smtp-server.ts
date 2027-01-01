import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer, type Server, type Socket } from "node:net";

export interface ReceivedMail {
  /** Headers and body, as they came over the wire. */
  readonly data: string;
  readonly recipients: readonly string[];
}

const LINE_END = "\r\n";
const DATA_END = "\r\n.\r\n";
const RECIPIENT = /^RCPT TO:<(?<address>.*?)>/iu;

/**
 * A plain SMTP server in memory, for what Mailpit cannot do: refuse, stall.
 * `replies` overrides the answer to a command, by its verb (`RCPT`, `DATA`...,
 * and `CONNECT` for the greeting); `null` never answers.
 */
export class TestSmtpServer {
  readonly commands: string[] = [];
  connections = 0;
  readonly received: ReceivedMail[] = [];
  readonly refusedAddresses = new Set<string>();
  readonly replies = new Map<string, string | null>();
  private readonly server: Server = createServer((socket) => {
    this.serve(socket);
  });
  private readonly sockets = new Set<Socket>();

  get openSockets(): number {
    return this.sockets.size;
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  async start(): Promise<void> {
    this.server.listen(0, "127.0.0.1");
    await once(this.server, "listening");
  }

  async stop(): Promise<void> {
    if (!this.server.listening) {
      return;
    }
    const closed = once(this.server, "close");
    this.server.close();
    for (const socket of this.sockets) {
      socket.destroy();
    }
    await closed;
  }

  private serve(socket: Socket): void {
    let buffer = "";
    let recipients: string[] = [];
    let readingData = false;
    this.connections += 1;
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => socket.destroy());

    const reply = (verb: string, standard: string): string | null => {
      const override = this.replies.get(verb);
      const answer = override === undefined ? standard : override;
      if (answer !== null) {
        socket.write(`${answer}${LINE_END}`);
      }
      return answer;
    };

    const onCommand = (line: string): void => {
      const verb = (line.split(" ")[0] ?? "").toUpperCase();
      this.commands.push(verb);
      if (verb === "RCPT") {
        const address = RECIPIENT.exec(line)?.groups?.address ?? "";
        const answer = reply(
          verb,
          this.refusedAddresses.has(address)
            ? `550 5.1.1 <${address}> does not exist`
            : "250 OK"
        );
        if (answer?.startsWith("250")) {
          recipients.push(address);
        }
      } else if (verb === "DATA") {
        readingData = reply(verb, "354 Go ahead")?.startsWith("354") === true;
      } else {
        reply(verb, verb === "QUIT" ? "221 Bye" : "250 OK");
      }
    };

    reply("CONNECT", "220 test ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const separator = readingData ? DATA_END : LINE_END;
        const end = buffer.indexOf(separator);
        if (end === -1) {
          return;
        }
        const content = buffer.slice(0, end);
        buffer = buffer.slice(end + separator.length);
        if (readingData) {
          readingData = false;
          if (reply("MESSAGE", "250 Accepted")?.startsWith("250")) {
            this.received.push({ data: content, recipients });
          }
          recipients = [];
        } else {
          onCommand(content);
        }
      }
    });
  }
}
