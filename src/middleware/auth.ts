import type { RequestHandler, Response } from "express";
import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "../config/env";
import { ALL_PERMISSIONS, type Permission } from "../config/permissions";
import { Admin } from "../models/Admin";
import { Role } from "../models/Role";
import { HttpError, unauthorized } from "../utils/errors";

type TokenClaims = { sub: string; typ: "admin" };

export type CurrentAdmin = {
  id: string;
  name: string;
  email: string;
  roleId: string;
  roleName: string;
  isSuperAdmin: boolean;
  permissions: Permission[];
};

export function signAdminToken(adminId: string): string {
  return jwt.sign({ sub: adminId, typ: "admin" } satisfies TokenClaims, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"],
    issuer: "sewa-sankalp-api",
  });
}

/** Resolve a member + role into the permission set the rest of the API uses. */
export async function loadCurrentAdmin(adminId: string): Promise<CurrentAdmin | null> {
  const admin = await Admin.findById(adminId).select("name email role isActive").lean();
  if (!admin?.isActive) return null;
  const role = await Role.findById(admin.role).select("name permissions isSuperAdmin").lean();
  if (!role) return null;
  return {
    id: String(admin._id),
    name: admin.name,
    email: admin.email,
    roleId: String(role._id),
    roleName: role.name,
    isSuperAdmin: role.isSuperAdmin,
    permissions: role.isSuperAdmin ? [...ALL_PERMISSIONS] : (role.permissions as Permission[]),
  };
}

/**
 * Verifies the JWT, then loads the member and their role on every request.
 * Two small indexed lookups — cheap at admin-panel traffic levels — and it means
 * permission edits, role changes and deactivations take effect immediately
 * instead of waiting for the token to expire.
 */
export const requireAdmin: RequestHandler = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw unauthorized();
  let claims: TokenClaims;
  try {
    claims = jwt.verify(header.slice(7), env.JWT_SECRET, {
      issuer: "sewa-sankalp-api",
      algorithms: ["HS256"],
    }) as TokenClaims;
  } catch {
    throw unauthorized("Invalid or expired token");
  }
  if (claims.typ !== "admin") throw unauthorized();
  const current = await loadCurrentAdmin(claims.sub);
  if (!current) throw unauthorized("Account is inactive or no longer exists");
  res.locals.admin = current;
  next();
};

export function currentAdmin(res: Response): CurrentAdmin {
  return res.locals.admin as CurrentAdmin;
}

export const forbidden = (message = "You don't have permission to do this") =>
  new HttpError(403, "FORBIDDEN", message);

/** Allows the request if the member has ANY of the listed permissions. */
export function requirePermission(...perms: Permission[]): RequestHandler {
  return (_req, res, next) => {
    const admin = currentAdmin(res);
    if (admin.isSuperAdmin || perms.some((p) => admin.permissions.includes(p))) return next();
    throw forbidden();
  };
}
