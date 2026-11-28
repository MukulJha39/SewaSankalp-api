import type { RequestHandler, Response } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { unauthorized } from "../utils/errors";

/**
 * Short-lived proof that the caller just verified this phone number by OTP.
 * Used for things more sensitive than booking (e.g. provider applications with
 * Aadhaar documents). `typ: "phone"` means requireAdmin never accepts it.
 */
type PhoneClaims = { sub: string; typ: "phone" };

const PHONE_SESSION_TTL = "30m";

export function signPhoneToken(phone: string): string {
  return jwt.sign({ sub: phone, typ: "phone" } satisfies PhoneClaims, env.JWT_SECRET, {
    expiresIn: PHONE_SESSION_TTL,
    issuer: "sewa-sankalp-api",
  });
}

export const requirePhoneSession: RequestHandler = (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw unauthorized("Please verify your mobile number first");
  let claims: PhoneClaims;
  try {
    claims = jwt.verify(header.slice(7), env.JWT_SECRET, {
      issuer: "sewa-sankalp-api",
      algorithms: ["HS256"],
    }) as PhoneClaims;
  } catch {
    throw unauthorized("Your session has expired. Please verify your number again.");
  }
  if (claims.typ !== "phone" || typeof claims.sub !== "string") throw unauthorized();
  res.locals.phone = claims.sub;
  next();
};

export function sessionPhone(res: Response): string {
  return res.locals.phone as string;
}
