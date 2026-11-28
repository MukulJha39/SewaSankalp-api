import { Schema, model } from "mongoose";

/**
 * A customer whose mobile number has been verified by OTP.
 * Phones with bookings made before OTP existed are treated as verified too
 * (see services/phoneVerification.ts) and get a record here on first check.
 */
const customerSchema = new Schema(
  {
    phone: { type: String, required: true, unique: true, trim: true },
    verifiedAt: { type: Date, required: true },
    // "otp" = verified with a code; "legacy" = had bookings before verification existed.
    verifiedVia: { type: String, enum: ["otp", "legacy"], required: true },
  },
  { timestamps: true, versionKey: false },
);

export const Customer = model("Customer", customerSchema);
