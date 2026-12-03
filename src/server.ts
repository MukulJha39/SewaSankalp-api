import cluster from "node:cluster";
import { availableParallelism } from "node:os";
import type { Server } from "node:http";
import { env } from "./config/env";
import { logger } from "./utils/logger";
import { connectMongo, disconnectMongo } from "./db/mongo";
import { disconnectRedis } from "./db/redis";
import { subscribeCatalogInvalidation } from "./services/catalog";
import { createApp } from "./app";
import { startKeepAlive } from "./jobs/keepAlive";

/**
 * Node runs JS on one core. In cluster mode the primary forks one worker per
 * core and the OS spreads incoming connections across them, so a single machine
 * uses all of its CPUs. Workers are stateless; scale further by running more
 * instances behind a load balancer.
 */
const workers = env.WEB_CONCURRENCY || availableParallelism();

if (cluster.isPrimary && workers > 1) {
  logger.info({ workers }, "Starting primary");
  for (let i = 0; i < workers; i++) cluster.fork();
  // Scheduled jobs run once here, not in every worker.
  const keepAlive = startKeepAlive();

  let shuttingDown = false;
  cluster.on("exit", (worker, code, signal) => {
    if (shuttingDown) return;
    logger.error({ pid: worker.process.pid, code, signal }, "Worker died; restarting");
    cluster.fork();
  });

  const stop = () => {
    shuttingDown = true;
    void keepAlive?.stop();
    for (const w of Object.values(cluster.workers ?? {})) w?.process.kill("SIGTERM");
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
} else {
  void startWorker();
}

async function startWorker() {
  await connectMongo();
  subscribeCatalogInvalidation();

  // Single-process mode (no cluster primary): this process owns the scheduled jobs.
  const keepAlive = cluster.isPrimary ? startKeepAlive() : null;

  const app = createApp();
  const server: Server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, pid: process.pid }, "API listening");
  });

  // Keep-alive must outlive the load balancer's idle timeout (60s on AWS ALB),
  // otherwise the LB reuses sockets we've closed and users see random 502s.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    void keepAlive?.stop();
    logger.info({ signal }, "Shutting down gracefully");
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    server.close(async () => {
      await Promise.allSettled([disconnectMongo(), disconnectRedis()]);
      process.exit(0);
    });
    server.closeIdleConnections();
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (err) => logger.error({ err }, "Unhandled rejection"));
}
