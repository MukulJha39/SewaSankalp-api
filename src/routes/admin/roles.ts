import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { ALL_PERMISSIONS, PERMISSION_CATALOG, type Permission } from "../../config/permissions";
import { Admin } from "../../models/Admin";
import { Role } from "../../models/Role";
import { currentAdmin, forbidden, requireAdmin, requirePermission } from "../../middleware/auth";
import { assertCanGrant } from "../../services/access";
import { conflict, notFound } from "../../utils/errors";
import { objectId, parse } from "../../utils/validate";

export const rolesRouter = Router();

/** GET /api/v1/admin/permissions — the catalog the role editor renders. */
export const permissionsHandler = [
  requireAdmin,
  (_req: unknown, res: import("express").Response) => {
    res.json({ data: PERMISSION_CATALOG });
  },
];

/** GET /api/v1/admin/roles — with member counts. Also needed when adding members. */
rolesRouter.get("/", requirePermission("roles.view", "members.manage"), async (_req, res) => {
  const [roles, counts] = await Promise.all([
    Role.find().sort({ isSuperAdmin: -1, isSystem: -1, name: 1 }).lean(),
    Admin.aggregate<{ _id: Types.ObjectId; n: number }>([{ $group: { _id: "$role", n: { $sum: 1 } } }]),
  ]);
  const byRole = new Map(counts.map((c) => [String(c._id), c.n]));
  const data = roles.map((r) => ({
    ...r,
    permissions: r.isSuperAdmin ? ALL_PERMISSIONS : r.permissions,
    memberCount: byRole.get(String(r._id)) ?? 0,
  }));
  res.json({ data });
});

const roleBody = z.object({
  name: z.string().trim().min(2).max(50),
  description: z.string().trim().max(200).default(""),
  permissions: z
    .array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]]))
    .max(ALL_PERMISSIONS.length)
    .transform((p) => [...new Set(p)]),
});

function duplicateName(err: unknown): never {
  if ((err as { code?: number }).code === 11000) throw conflict("A role with this name already exists");
  throw err;
}

/** POST /api/v1/admin/roles */
rolesRouter.post("/", requirePermission("roles.manage"), async (req, res) => {
  const body = parse(roleBody, req.body);
  assertCanGrant(currentAdmin(res), body.permissions);
  const created = await Role.create(body).catch(duplicateName);
  res.status(201).json({ data: { ...created.toObject(), memberCount: 0 } });
});

/** PATCH /api/v1/admin/roles/:id */
rolesRouter.patch("/:id", requirePermission("roles.manage"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const body = parse(roleBody.partial(), req.body);
  const role = await Role.findById(id);
  if (!role) throw notFound("Role");
  if (role.isSystem || role.isSuperAdmin) throw forbidden("Built-in roles can't be edited");

  const actor = currentAdmin(res);
  if (body.permissions) {
    // Only check permissions being *added*: removing ones you don't hold is fine.
    const added = body.permissions.filter((p) => !role.permissions.includes(p));
    assertCanGrant(actor, added);
    role.permissions = body.permissions;
  }
  if (body.name !== undefined) role.name = body.name;
  if (body.description !== undefined) role.description = body.description;
  await role.save().catch(duplicateName);
  const memberCount = await Admin.countDocuments({ role: role._id });
  res.json({ data: { ...role.toObject(), memberCount } });
});

/** DELETE /api/v1/admin/roles/:id — only when nobody has the role. */
rolesRouter.delete("/:id", requirePermission("roles.manage"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const role = await Role.findById(id).lean();
  if (!role) throw notFound("Role");
  if (role.isSystem || role.isSuperAdmin) throw forbidden("Built-in roles can't be deleted");
  const members = await Admin.countDocuments({ role: role._id });
  if (members > 0) throw conflict(`Move the ${members} member(s) with this role to another role first`);
  await Role.deleteOne({ _id: role._id });
  res.json({ data: { ok: true } });
});
