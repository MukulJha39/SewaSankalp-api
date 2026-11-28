import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { Admin } from "../../models/Admin";
import { Role } from "../../models/Role";
import { currentAdmin, forbidden, requirePermission } from "../../middleware/auth";
import { assertCanAssignRole, assertNotLastSuperAdmin } from "../../services/access";
import { badRequest, conflict, notFound } from "../../utils/errors";
import { hashPassword } from "../../utils/password";
import { objectId, parse } from "../../utils/validate";

export const membersRouter = Router();

type RoleLite = { _id: Types.ObjectId; name: string; isSuperAdmin: boolean; permissions: string[] };

/** GET /api/v1/admin/members */
membersRouter.get("/", requirePermission("members.view", "members.manage"), async (_req, res) => {
  const rows = await Admin.find()
    .sort({ isActive: -1, name: 1 })
    .populate<{ role: RoleLite | null }>("role", "name isSuperAdmin")
    .lean();
  const data = rows.map((m) => ({
    _id: m._id,
    name: m.name,
    email: m.email,
    isActive: m.isActive,
    lastLoginAt: m.lastLoginAt,
    createdAt: m.createdAt,
    role: m.role ? { _id: m.role._id, name: m.role.name, isSuperAdmin: m.role.isSuperAdmin } : null,
  }));
  res.json({ data });
});

const createBody = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.email().trim().toLowerCase(),
  password: z.string().min(10, "Use at least 10 characters").max(200),
  roleId: objectId,
});

async function findRole(id: string) {
  const role = await Role.findById(id).select("name isSuperAdmin permissions").lean();
  if (!role) throw badRequest("Selected role doesn't exist");
  return role;
}

/** POST /api/v1/admin/members */
membersRouter.post("/", requirePermission("members.manage"), async (req, res) => {
  const body = parse(createBody, req.body);
  const actor = currentAdmin(res);
  const role = await findRole(body.roleId);
  assertCanAssignRole(actor, role);

  const created = await Admin.create({
    name: body.name,
    email: body.email,
    passwordHash: await hashPassword(body.password),
    role: role._id,
    createdBy: new Types.ObjectId(actor.id),
  }).catch((err) => {
    if (err?.code === 11000) throw conflict("A member with this email already exists");
    throw err;
  });
  res.status(201).json({
    data: {
      _id: created._id,
      name: created.name,
      email: created.email,
      isActive: created.isActive,
      createdAt: created.createdAt,
      role: { _id: role._id, name: role.name, isSuperAdmin: role.isSuperAdmin },
    },
  });
});

const updateBody = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  roleId: objectId.optional(),
  isActive: z.boolean().optional(),
  // Reset another member's password.
  password: z.string().min(10, "Use at least 10 characters").max(200).optional(),
});

/** PATCH /api/v1/admin/members/:id { name?, roleId?, isActive?, password? } */
membersRouter.patch("/:id", requirePermission("members.manage"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const body = parse(updateBody, req.body);
  const actor = currentAdmin(res);

  const member = await Admin.findById(id).populate<{ role: RoleLite | null }>("role", "name isSuperAdmin permissions");
  if (!member) throw notFound("Member");
  const targetIsSuper = member.role?.isSuperAdmin ?? false;
  const isSelf = String(member._id) === actor.id;

  if (targetIsSuper && !actor.isSuperAdmin) throw forbidden("Only a Super Admin can change another Super Admin");
  if (isSelf && (body.roleId !== undefined || body.isActive === false)) {
    throw forbidden("You can't change your own role or deactivate yourself");
  }

  const set: Record<string, unknown> = {};
  let newRole: RoleLite | null = null;
  if (body.roleId && body.roleId !== String(member.role?._id)) {
    newRole = await findRole(body.roleId);
    assertCanAssignRole(actor, newRole);
    if (targetIsSuper && !newRole.isSuperAdmin) await assertNotLastSuperAdmin(id);
    set.role = newRole._id;
  }
  if (body.isActive === false && targetIsSuper && member.isActive) await assertNotLastSuperAdmin(id);
  if (body.isActive !== undefined) set.isActive = body.isActive;
  if (body.name !== undefined) set.name = body.name;
  if (body.password) set.passwordHash = await hashPassword(body.password);

  await Admin.updateOne({ _id: id }, { $set: set });
  const role = newRole ?? member.role;
  res.json({
    data: {
      _id: member._id,
      name: (set.name as string) ?? member.name,
      email: member.email,
      isActive: (set.isActive as boolean) ?? member.isActive,
      lastLoginAt: member.lastLoginAt,
      createdAt: member.createdAt,
      role: role ? { _id: role._id, name: role.name, isSuperAdmin: role.isSuperAdmin } : null,
    },
  });
});
