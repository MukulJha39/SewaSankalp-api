import express from "express";
import helmet from "helmet";
import compression from "compression";
import cors from "cors";
import { pinoHttp } from "pino-http";
import { randomUUID } from "node:crypto";
import { env } from "./config/env";
import { logger } from "./utils/logger";
import { globalLimiter } from "./middleware/rateLimit";
import { errorHandler, notFoundHandler } from "./middleware/error";
import { healthRouter } from "./routes/health";
import { statusRouter } from "./routes/status";
import { servicesRouter } from "./routes/services";
import { bookingsRouter } from "./routes/bookings";
import { phoneRouter } from "./routes/phone";
import { razorpayWebhook } from "./routes/paymentsWebhook";
import { geoRouter } from "./routes/geo";
import { providerApplicationsRouter } from "./routes/providerApplications";
import { adminRouter } from "./routes/admin";

export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", env.TRUST_PROXY); // needed for correct client IPs behind a load balancer
  app.set("etag", "weak"); // lets clients revalidate the catalog with 304s

  // Health checks first: no logging/limits, they're hit constantly by the LB.
  app.use("/health", healthRouter);
  app.use(statusRouter); // GET / — human-readable "is the API live?" page

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = (req.headers["x-request-id"] as string) || randomUUID();
        res.setHeader("X-Request-Id", id);
        return id;
      },
      autoLogging: { ignore: (req) => req.method === "GET" && env.NODE_ENV === "production" },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGINS,
      methods: ["GET", "POST", "PATCH", "DELETE"],
      allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-Request-Id"],
      maxAge: 86_400, // cache preflights for a day
    }),
  );
  app.use(compression());
  // Razorpay webhooks are verified against the exact raw bytes, so this route runs
  // before the JSON parser below.
  app.post("/api/v1/payments/razorpay/webhook", express.raw({ type: "application/json", limit: "1mb" }), razorpayWebhook);
  app.use(express.json({ limit: "16kb" })); // small cap blocks large-body abuse

  const api = express.Router();
  api.use(globalLimiter);
  api.use("/services", servicesRouter);
  api.use("/bookings", bookingsRouter);
  api.use("/phone", phoneRouter);
  api.use("/geo", geoRouter);
  api.use("/provider-applications", providerApplicationsRouter);
  api.use("/admin", adminRouter);
  app.use("/api/v1", api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
