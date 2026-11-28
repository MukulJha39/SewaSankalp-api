import { Router } from "express";
import { isMongoReady } from "../db/mongo";
import { redis } from "../db/redis";

export const healthRouter = Router();

/** Liveness: the process is up. Point the orchestrator's restart probe here. */
healthRouter.get("/live", (_req, res) => {
  res.json({ status: "ok" });
});

/** Readiness: dependencies are reachable. Point the load balancer's health check here. */
healthRouter.get("/ready", (_req, res) => {
  const mongo = isMongoReady();
  const redisOk = redis ? redis.status === "ready" : null;
  const ok = mongo && redisOk !== false;
  res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "unavailable", mongo, redis: redisOk });
});
