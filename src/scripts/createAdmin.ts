/**
 * Creates (or resets the password of) a Super Admin from ADMIN_EMAIL / ADMIN_PASSWORD.
 *   npm run create-admin
 */
import mongoose from "mongoose";
import { connectMongo } from "../db/mongo";
import { Admin } from "../models/Admin";
import { ensureSuperAdminRole } from "../services/roles";
import { hashPassword } from "../utils/password";
import { logger } from "../utils/logger";

async function main() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD");
  if (password.length < 10) throw new Error("ADMIN_PASSWORD must be at least 10 characters");

  await connectMongo();
  const role = await ensureSuperAdminRole();
  const passwordHash = await hashPassword(password);
  await Admin.updateOne(
    { email },
    {
      $set: { passwordHash, isActive: true, role: role._id },
      $setOnInsert: { email, name: process.env.ADMIN_NAME ?? "Super Admin" },
    },
    { upsert: true },
  );
  logger.info({ email }, "Super Admin account ready");
}

main()
  .catch((err) => {
    logger.error({ err }, "create-admin failed");
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
