import { Schema, model } from "mongoose";

/** One pending OTP per phone. The code itself is never stored, only its HMAC. */
const otpChallengeSchema = new Schema(
  {
    phone: { type: String, required: true, unique: true },
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    // Wrong guesses against the current code.
    attempts: { type: Number, default: 0 },
    // Codes sent in the current send window (caps SMS spend per number).
    sendCount: { type: Number, default: 1 },
    sendWindowStart: { type: Date, required: true },
    lastSentAt: { type: Date, required: true },
  },
  { versionKey: false },
);

// Mongo removes the document an hour after its code expires (keeps the send window long enough).
otpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 * 60 });

export const OtpChallenge = model("OtpChallenge", otpChallengeSchema);
