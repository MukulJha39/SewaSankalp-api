import type { Permission } from "../config/permissions";
import type { CurrentAdmin } from "../middleware/auth";
import { forbidden } from "../middleware/auth";
import { Admin } from "../models/Admin";
import { Role } from "../models/Role";
import { HttpError } from "../utils/errors";

/**
 * Privilege-escalation guard: you can only hand out permissions you hold
 * yourself. Otherwise anyone with "roles.manage" could grant themselves everything.
 */
export function assertCanGrant(actor: CurrentAdmin, permissions: readonly string[]): void {
  if (actor.isSuperAdmin) return;
  const missing = permissions.filter((p) => !actor.permissions.includes(p as Permission));
  if (missing.length) {
    throw forbidden(`You can't grant permissions you don't have yourself: ${missing.join(", ")}`);
  }
}

/** Can `actor` put someone into `role`? */
export function assertCanAssignRole(
  actor: CurrentAdmin,
  role: { isSuperAdmin: boolean; permissions: readonly string[] },
): void {
  if (role.isSuperAdmin && !actor.isSuperAdmin) throw forbidden("Only a Super Admin can assign the Super Admin role");
  assertCanGrant(actor, role.permissions);
}

/** Never let the last active Super Admin be demoted or deactivated (that would lock everyone out). */
export async function assertNotLastSuperAdmin(memberId: string): Promise<void> {
  const superRoles = await Role.find({ isSuperAdmin: true }).distinct("_id");
  const others = await Admin.countDocuments({ _id: { $ne: memberId }, role: { $in: superRoles }, isActive: true });
  if (others === 0) {
    throw new HttpError(409, "LAST_SUPER_ADMIN", "There must always be at least one active Super Admin");
  }
}
