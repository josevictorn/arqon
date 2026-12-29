// VIOLATION application-no-infra (x3): application importing persistence drivers.
import type { PrismaClient } from "@prisma/client";
import type Redis from "ioredis";
import type { Db } from "mongodb";

export type Drivers = [PrismaClient, Redis, Db];
