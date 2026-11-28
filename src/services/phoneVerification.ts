import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { env, isProd } from "../config/env";
import { Booking } from "../models/Booking";
import { Customer } from "../models/Customer";
import { OtpChallenge } from "../models/OtpChallenge";
import { HttpError, badRequest } from "../utils/errors";
import { logger } from "../utils/logger";

export const OTP_LENGTH = 6;
const OTP_TTL_MS = 5 * 60_000;
const RESEND_COOLDOWN_MS = 30_000;
const MAX_ATTEMPTS = 5;
const MAX_SENDS_PER_WINDOW = 5;
const SEND_WINDOW_MS = 60 * 60_000;

function hashCode(phone: string, code: string): string {
  return createHmac("sha256", env.JWT_SECRET).update(`otp:${phone}:${code}`).digest("hex");
}

/**
 * True when the number was verified by OTP, or has booked with us before
 * (returning customers from before verification existed aren't asked again).
 */
export async function isPhoneVerified(phone: string): Promise<boolean> {
  if (await Customer.exists({ phone })) return true;
  if (!(await Booking.exists({ "customer.phone": phone }))) return false;
  await Customer.updateOne(
    { phone },
    { $setOnInsert: { phone, verifiedAt: new Date(), verifiedVia: "legacy" } },
    { upsert: true },
  );
  return true;
}

/**
 * Delivers the code by SMS. No SMS gateway is wired up yet, so the code is
 * logged on the server. Replace the body with your provider (MSG91, Twilio, ...).
 */
async function deliverOtp(phone: string, code: string): Promise<void> {
  if (isProd) {
    // Fail loudly rather than pretending a code was sent.
    throw new HttpError(503, "SMS_UNAVAILABLE", "SMS delivery is not configured");
  }
  logger.info({ otpPhone: phone.slice(-4).padStart(phone.length, "*"), code }, "OTP generated (dev: not sent by SMS)");
}

export type SendResult = { expiresIn: number; resendIn: number; devCode?: string };

export async function sendOtp(phone: string): Promise<SendResult> {
  const now = Date.now();
  const existing = await OtpChallenge.findOne({ phone }).lean();

  let sendCount = 1;
  let sendWindowStart = new Date(now);
  if (existing) {
    const sinceLast = now - existing.lastSentAt.getTime();
    if (sinceLast < RESEND_COOLDOWN_MS) {
      const wait = Math.ceil((RESEND_COOLDOWN_MS - sinceLast) / 1000);
      throw new HttpError(429, "OTP_COOLDOWN", `Please wait ${wait}s before requesting a new code`, { resendIn: wait });
    }
    if (now - existing.sendWindowStart.getTime() < SEND_WINDOW_MS) {
      if (existing.sendCount >= MAX_SENDS_PER_WINDOW) {
        throw new HttpError(429, "OTP_LIMIT", "Too many codes requested for this number. Try again later.");
      }
      sendCount = existing.sendCount + 1;
      sendWindowStart = existing.sendWindowStart;
    }
  }

  const code = String(randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, "0");
  await OtpChallenge.updateOne(
    { phone },
    {
      $set: {
        codeHash: hashCode(phone, code),
        expiresAt: new Date(now + OTP_TTL_MS),
        attempts: 0,
        sendCount,
        sendWindowStart,
        lastSentAt: new Date(now),
      },
    },
    { upsert: true },
  );
  await deliverOtp(phone, code);

  return {
    expiresIn: OTP_TTL_MS / 1000,
    resendIn: RESEND_COOLDOWN_MS / 1000,
    // Lets you test the flow locally without an SMS gateway. Never returned in production.
    ...(isProd ? {} : { devCode: code }),
  };
}

export async function verifyOtp(phone: string, code: string): Promise<void> {
  const challenge = await OtpChallenge.findOne({ phone });
  if (!challenge || challenge.expiresAt.getTime() < Date.now()) {
    throw badRequest("This code has expired. Please request a new one.");
  }
  if (challenge.attempts >= MAX_ATTEMPTS) {
    throw new HttpError(429, "OTP_ATTEMPTS", "Too many wrong attempts. Please request a new code.");
  }

  const expected = Buffer.from(challenge.codeHash, "hex");
  const actual = Buffer.from(hashCode(phone, code), "hex");
  if (!timingSafeEqual(expected, actual)) {
    // Atomic increment so parallel guesses can't all slip under the limit.
    await OtpChallenge.updateOne({ _id: challenge._id }, { $inc: { attempts: 1 } });
    const left = MAX_ATTEMPTS - challenge.attempts - 1;
    throw new HttpError(400, "OTP_INVALID", "Incorrect code", { attemptsLeft: Math.max(left, 0) });
  }

  // Delete first so the same code can't be used twice.
  const { deletedCount } = await OtpChallenge.deleteOne({ _id: challenge._id, codeHash: challenge.codeHash });
  if (!deletedCount) throw badRequest("This code has already been used. Please request a new one.");
  await Customer.updateOne(
    { phone },
    { $set: { verifiedAt: new Date(), verifiedVia: "otp" }, $setOnInsert: { phone } },
    { upsert: true },
  );
}
