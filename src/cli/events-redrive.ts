import "reflect-metadata";
import type { INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { IntegrationEventSubscriptions } from "@/shared/application/messaging/integration-event-subscriptions";
import { formatEnvInvalidLine, loadEnv } from "@/shared/infra/config/load-env";
import {
  EventDeliveryRedrive,
  type RedriveFilter,
} from "@/shared/infra/messaging/event-delivery.redrive";
import { EventsRedriveModule } from "./events-redrive.module";
import { parseRedriveArgs, REDRIVE_USAGE } from "./parse-redrive-args";

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const fail = (line: string): void => {
  process.stderr.write(`${line}\n`);
  process.exitCode = 1;
};

const redrive = async (
  app: INestApplicationContext,
  filter: RedriveFilter
): Promise<void> => {
  const count = await app.get(EventDeliveryRedrive).redrive(filter);
  if (filter.by === "id" && count === 0) {
    fail(`No FAILED delivery with id ${filter.id}.`);
    return;
  }
  print(`${count} FAILED deliveries sent back to PENDING.`);
  if (
    filter.by === "consumer" &&
    !app
      .get(IntegrationEventSubscriptions)
      .consumerNames()
      .includes(filter.consumer)
  ) {
    process.stderr.write(
      `Warning: no consumer "${filter.consumer}" in this version of the code. Its deliveries stay PENDING and are never processed.\n`
    );
  }
};

/** `pnpm events:redrive` (T4.12b, ADR-0039). Arguments first: no env, no store. */
const main = async (): Promise<void> => {
  const parsed = parseRedriveArgs(process.argv.slice(2));
  if (parsed.isLeft()) {
    fail(`${parsed.value}\n\n${REDRIVE_USAGE}`);
    return;
  }
  const command = parsed.value;
  if (command.action === "help") {
    print(REDRIVE_USAGE);
    return;
  }
  const env = loadEnv();
  if (env.isLeft()) {
    process.stderr.write(formatEnvInvalidLine(env.value));
    process.exitCode = 1;
    return;
  }

  const app = await NestFactory.createApplicationContext(EventsRedriveModule, {
    abortOnError: false,
    logger: false,
  });
  try {
    if (command.action === "count") {
      const count = await app
        .get(EventDeliveryRedrive)
        .countFailed(command.filter);
      print(
        `${count} FAILED deliveries. Nothing changed: add --yes to redrive them.`
      );
      return;
    }
    await redrive(app, command.filter);
  } finally {
    await app.close();
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`events:redrive failed: ${String(error)}\n`);
  // Not `exitCode`: a store that did connect would keep the process alive.
  process.exit(1);
});
