import cron, { type ScheduledTask } from "node-cron";
import { env } from "../config/env";
import { logger } from "../utils/logger";

const PING_TIMEOUT_MS = 10_000;

/**
 * Pings the API's own public URL on a schedule so free-tier hosts don't idle it
 * out (Render sleeps a free service after ~15 min without inbound traffic, and
 * the next request then waits for a cold start).
 *
 * The ping goes to the public URL, not localhost: only requests that arrive
 * through the host's proxy count as traffic. /health/ready is unlogged, not rate
 * limited, and also confirms MongoDB/Redis are still reachable.
 *
 * Call this from exactly one process (the cluster primary), or every worker
 * would ping.
 */
export function startKeepAlive(): ScheduledTask | null {
  if (!env.KEEP_ALIVE_URL) {
    logger.debug("Keep-alive disabled (set KEEP_ALIVE_URL to enable)");
    return null;
  }
  if (!cron.validate(env.KEEP_ALIVE_CRON)) {
    logger.error({ cron: env.KEEP_ALIVE_CRON }, "Keep-alive disabled: KEEP_ALIVE_CRON is not a valid cron expression");
    return null;
  }

  const target = `${env.KEEP_ALIVE_URL}/health/ready`;
  const task = cron.schedule(
    env.KEEP_ALIVE_CRON,
    async () => {
      const started = Date.now();
      try {
        const res = await fetch(target, {
          headers: { "User-Agent": "sewa-sankalp-keepalive" },
          signal: AbortSignal.timeout(PING_TIMEOUT_MS),
        });
        const ms = Date.now() - started;
        if (res.ok) logger.debug({ status: res.status, ms }, "Keep-alive ping ok");
        else logger.warn({ status: res.status, ms, target }, "Keep-alive ping: API not ready");
      } catch (err) {
        logger.warn({ err, target }, "Keep-alive ping failed");
      }
    },
    { name: "keep-alive", noOverlap: true },
  );

  logger.info({ target, cron: env.KEEP_ALIVE_CRON }, "Keep-alive scheduled");
  return task;
}
