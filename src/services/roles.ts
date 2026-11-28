import { SUPER_ADMIN_ROLE_NAME } from "../config/permissions";
import { Role } from "../models/Role";

/** Make sure the built-in Super Admin role exists; returns it. Idempotent. */
export async function ensureSuperAdminRole() {
  return Role.findOneAndUpdate(
    { isSuperAdmin: true },
    {
      $setOnInsert: {
        name: SUPER_ADMIN_ROLE_NAME,
        nameKey: SUPER_ADMIN_ROLE_NAME.toLowerCase(),
        description: "Full access to everything, including team and role management",
        permissions: [],
        isSuperAdmin: true,
        isSystem: true,
      },
    },
    { upsert: true, new: true },
  );
}
