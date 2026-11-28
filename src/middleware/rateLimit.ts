import { rateLimit, type Options } from "express-rate-limit";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import { redis } from "../db/redis";
import { env } from "../config/env";

/**
 * Without Redis, each worker counts separately (limits are per process).
 * With REDIS_URL set, counts are shared across all workers and instances.
 *
 * Limits are deliberately generous: many Indian mobile users sit behind carrier
 * NAT and share one public IP, so tight per-IP limits would block real people.
 */
function limiter(prefix: string, opts: Partial<Options>) {
  return rateLimit({
    standardHeaders: "draft-8",
    legacyHeaders: false,
    ...(redis
      ? {
          store: new RedisStore({
            prefix: `rl:${prefix}:`,
            sendCommand: (command: string, ...args: string[]) =>
              redis!.call(command, ...args) as Promise<RedisReply>,
          }),
        }
      : {}),
    handler: (_req, res, _next, options) => {
      res.status(options.statusCode).json({
        error: { code: "RATE_LIMITED", message: "Too many requests, please try again shortly" },
      });
    },
    skip: () => !env.RATE_LIMIT_ENABLED,
    ...opts,
  });
}

/** Applied to every /api route. */
export const globalLimiter = limiter("global", { windowMs: 60_000, limit: 600 });

/** Booking creation: writes to the DB, so keep tighter. */
export const bookingLimiter = limiter("booking", { windowMs: 10 * 60_000, limit: 30 });

/** Booking status lookups by reference + phone (prevents enumeration). */
export const lookupLimiter = limiter("lookup", { windowMs: 10 * 60_000, limit: 60 });

/** "Is this number verified?" checks while filling in the booking form. */
export const phoneStatusLimiter = limiter("phone-status", { windowMs: 10 * 60_000, limit: 60 });

/** Sending OTPs costs money per SMS; per-number limits also apply in the service. */
export const otpSendLimiter = limiter("otp-send", { windowMs: 10 * 60_000, limit: 10 });

/** OTP guesses (each code also locks after a few wrong attempts). */
export const otpVerifyLimiter = limiter("otp-verify", { windowMs: 10 * 60_000, limit: 30 });

/** Provider applications carry photo uploads; keep submissions tight. */
export const applicationSubmitLimiter = limiter("application-submit", { windowMs: 60 * 60_000, limit: 10 });

/** GPS -> area lookups go to OpenStreetMap, which we must not hammer. */
export const geoLimiter = limiter("geo", { windowMs: 10 * 60_000, limit: 30 });

/** Admin login: brute-force protection. Successful logins don't count. */
export const loginLimiter = limiter("login", {
  windowMs: 15 * 60_000,
  limit: 10,
  skipSuccessfulRequests: true,
});
