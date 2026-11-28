import { Router } from "express";
import { z } from "zod";
import { Admin } from "../../models/Admin";
import { currentAdmin, loadCurrentAdmin, requireAdmin, signAdminToken } from "../../middleware/auth";
import { loginLimiter } from "../../middleware/rateLimit";
import { badRequest, unauthorized } from "../../utils/errors";
import { hashPassword, verifyPassword } from "../../utils/password";
import { parse } from "../../utils/validate";

export const authRouter = Router();

const loginBody = z.object({ email: z.email().trim().toLowerCase(), password: z.string().min(1).max(200) });

/** POST /api/v1/admin/auth/login -> { token, me } */
authRouter.post("/auth/login", loginLimiter, async (req, res) => {
  const { email, password } = parse(loginBody, req.body);
  const admin = await Admin.findOne({ email, isActive: true }).select("+passwordHash");
  if (!admin || !(await verifyPassword(password, admin.passwordHash))) {
    throw unauthorized("Invalid email or password");
  }
  const me = await loadCurrentAdmin(String(admin._id));
  if (!me) throw unauthorized("Your account has no role assigned. Ask a Super Admin.");
  await Admin.updateOne({ _id: admin._id }, { $set: { lastLoginAt: new Date() } });
  res.json({ data: { token: signAdminToken(String(admin._id)), me } });
});

/** GET /api/v1/admin/me -> current member, role and effective permissions */
authRouter.get("/me", requireAdmin, (_req, res) => {
  res.json({ data: currentAdmin(res) });
});

const passwordBody = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(10, "Use at least 10 characters").max(200),
});

/** POST /api/v1/admin/me/password */
authRouter.post("/me/password", requireAdmin, async (req, res) => {
  const { currentPassword, newPassword } = parse(passwordBody, req.body);
  const admin = await Admin.findById(currentAdmin(res).id).select("+passwordHash");
  if (!admin || !(await verifyPassword(currentPassword, admin.passwordHash))) {
    throw badRequest("Current password is incorrect");
  }
  admin.passwordHash = await hashPassword(newPassword);
  await admin.save();
  res.json({ data: { ok: true } });
});
