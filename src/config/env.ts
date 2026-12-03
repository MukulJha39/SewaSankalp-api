import "dotenv/config";
import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  MONGODB_URI: z.string().min(1).default("mongodb://127.0.0.1:27017/sewa_sankalp"),
  MONGO_POOL_SIZE: z.coerce.number().int().positive().default(50),
  REDIS_URL: z.string().optional().transform((v) => (v ? v : undefined)),
  WEB_CONCURRENCY: z.coerce.number().int().min(0).default(0),
  CORS_ORIGINS: z
    .string()
    .default("http://localhost:3000")
    .transform((v) => v.split(",").map((o) => o.trim()).filter(Boolean)),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  JWT_EXPIRES_IN: z.string().default("12h"),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  // Only for local load testing from a single machine. Never disable in production.
  RATE_LIMIT_ENABLED: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  // Reverse geocoding (GPS -> area name) via OpenStreetMap Nominatim. Point this at a
  // self-hosted or paid Nominatim for heavy traffic; the public one allows ~1 request/second.
  NOMINATIM_URL: z
    .string()
    .url()
    .default("https://nominatim.openstreetmap.org")
    .transform((v) => v.replace(/\/$/, "")),
  // Nominatim's policy requires an identifying User-Agent for your app.
  GEOCODER_USER_AGENT: z.string().min(3).default("SewaSankalp/1.0 (local service booking)"),
  // Razorpay (booking fee). Without both keys the API runs but payment endpoints answer 503.
  RAZORPAY_KEY_ID: z.string().optional().transform((v) => v || undefined),
  RAZORPAY_KEY_SECRET: z.string().optional().transform((v) => v || undefined),
  // Dashboard -> Webhooks secret. Optional, but recommended: it marks bookings paid even if
  // the customer closes the page right after paying.
  RAZORPAY_WEBHOOK_SECRET: z.string().optional().transform((v) => v || undefined),
  // Per-booking fees in rupees, charged online before a booking can be confirmed.
  PLATFORM_FEE: z.coerce.number().int().min(0).max(10_000).default(25),
  CONVENIENCE_FEE: z.coerce.number().int().min(0).max(10_000).default(25),
  // Keep-alive: pings <KEEP_ALIVE_URL>/health/ready on a schedule so free-tier hosts
  // (e.g. Render) don't put the API to sleep. Must be the PUBLIC URL: only traffic that
  // arrives through the host's proxy resets its idle timer. Falls back to Render's
  // RENDER_EXTERNAL_URL; with neither set, the job stays off (e.g. local dev).
  KEEP_ALIVE_URL: z
    .string()
    .optional()
    .transform((v) => (v || process.env.RENDER_EXTERNAL_URL || "").replace(/\/$/, "") || undefined)
    .pipe(z.string().url().optional()),
  // node-cron expression. Default: every 4 minutes.
  KEEP_ALIVE_CRON: z.string().default("*/4 * * * *"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:\n" + z.prettifyError(parsed.error));
  process.exit(1);
}

export const env = parsed.data;
export const isProd = env.NODE_ENV === "production";
