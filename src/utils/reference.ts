import { randomInt } from "node:crypto";

// No 0/O/1/I to avoid confusion when read out over the phone.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/** 8 chars over a 32-symbol alphabet ≈ 1.1 trillion combinations. */
export function bookingReference(): string {
  let out = "SS-";
  for (let i = 0; i < 8; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}
