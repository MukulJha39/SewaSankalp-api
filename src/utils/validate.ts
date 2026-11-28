import { z } from "zod";
import { isValidObjectId } from "mongoose";
import { badRequest } from "./errors";

/** Parse untrusted input, throwing a 400 with field-level details on failure. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest(
      "Validation failed",
      result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    );
  }
  return result.data;
}

export const objectId = z.string().refine(isValidObjectId, "Invalid id");

/** Accepts "98765 43210", "+91-98765-43210", etc. and stores digits with optional leading +. */
export const phone = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ""))
  .pipe(z.string().regex(/^\+?[0-9]{10,15}$/, "Enter a valid mobile number"));
