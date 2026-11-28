import { Router } from "express";
import { z } from "zod";
import { otpSendLimiter, otpVerifyLimiter, phoneStatusLimiter } from "../middleware/rateLimit";
import { signPhoneToken } from "../middleware/phoneSession";
import { OTP_LENGTH, isPhoneVerified, sendOtp, verifyOtp } from "../services/phoneVerification";
import { parse, phone } from "../utils/validate";

export const phoneRouter = Router();

// POST bodies rather than query strings, so numbers don't end up in access logs.
const phoneBody = z.object({ phone });
const otpBody = z.object({
  phone,
  // "booking": skip the SMS for numbers that are already verified.
  // "session": always send, the caller needs fresh proof (e.g. provider applications).
  purpose: z.enum(["booking", "session"]).default("booking"),
});
const verifyBody = z.object({ phone, code: z.string().trim().regex(new RegExp(`^[0-9]{${OTP_LENGTH}}$`), "Enter the code") });

/** POST /api/v1/phone/status { phone } -> { verified } */
phoneRouter.post("/status", phoneStatusLimiter, async (req, res) => {
  const { phone: p } = parse(phoneBody, req.body);
  res.set("Cache-Control", "no-store");
  res.json({ data: { verified: await isPhoneVerified(p) } });
});

/** POST /api/v1/phone/otp { phone, purpose? } -> sends a code by SMS */
phoneRouter.post("/otp", otpSendLimiter, async (req, res) => {
  const { phone: p, purpose } = parse(otpBody, req.body);
  if (purpose === "booking" && (await isPhoneVerified(p))) {
    res.json({ data: { alreadyVerified: true } });
    return;
  }
  res.json({ data: await sendOtp(p) });
});

/**
 * POST /api/v1/phone/verify { phone, code }
 * Marks the number verified and returns a short-lived session token for it.
 */
phoneRouter.post("/verify", otpVerifyLimiter, async (req, res) => {
  const { phone: p, code } = parse(verifyBody, req.body);
  await verifyOtp(p, code);
  res.set("Cache-Control", "no-store");
  res.json({ data: { verified: true, token: signPhoneToken(p) } });
});
