import Redis from "ioredis";
import { env } from "../config/env";
import { logger } from "../utils/logger";

/** Shared Redis client, or null when REDIS_URL is not configured. */
export const redis: Redis | null = env.REDIS_URL
  ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, enableOfflineQueue: true })
  : null;

redis?.on("error", (err) => logger.error({ err }, "Redis error"));
redis?.on("ready", () => logger.info("Redis connected"));

export async function disconnectRedis(): Promise<void> {
  await redis?.quit();
}
