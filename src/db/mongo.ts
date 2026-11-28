import mongoose from "mongoose";
import { env, isProd } from "../config/env";
import { logger } from "../utils/logger";

mongoose.set("strictQuery", true);

export async function connectMongo(): Promise<void> {
  mongoose.connection.on("disconnected", () => logger.warn("MongoDB disconnected"));
  mongoose.connection.on("reconnected", () => logger.info("MongoDB reconnected"));
  mongoose.connection.on("error", (err) => logger.error({ err }, "MongoDB error"));

  await mongoose.connect(env.MONGODB_URI, {
    maxPoolSize: env.MONGO_POOL_SIZE,
    minPoolSize: Math.min(5, env.MONGO_POOL_SIZE),
    serverSelectionTimeoutMS: 10_000,
    socketTimeoutMS: 45_000,
    // Index builds on every boot of every worker are wasteful in production;
    // run `npm run seed` (which calls syncIndexes) during deploys instead.
    autoIndex: !isProd,
    retryWrites: true,
  });
  logger.info({ pool: env.MONGO_POOL_SIZE }, "MongoDB connected");
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}

export function isMongoReady(): boolean {
  return mongoose.connection.readyState === 1;
}
