import { Router } from "express";
import { z } from "zod";
import { Service, SERVICE_CATEGORIES } from "../../models/Service";
import { requirePermission } from "../../middleware/auth";
import { invalidateCatalog } from "../../services/catalog";
import { conflict, notFound } from "../../utils/errors";
import { objectId, parse } from "../../utils/validate";

export const servicesAdminRouter = Router();

const localized = z.object({ hi: z.string().trim().min(1).max(120), en: z.string().trim().min(1).max(120) });

const serviceBody = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{2,40}$/, "Use lowercase letters, numbers and dashes"),
  icon: z.string().trim().min(1).max(16),
  category: z.enum(SERVICE_CATEGORIES),
  name: localized,
  description: localized,
  price: z.number().int().min(0).max(1_000_000),
  rating: z.number().min(0).max(5).default(0),
  badge: localized.nullable().optional(),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().default(0),
});

/** GET /api/v1/admin/services (includes inactive). Needed to pick services for providers too. */
servicesAdminRouter.get(
  "/",
  requirePermission("services.view", "providers.view", "bookings.view"),
  async (_req, res) => {
    const data = await Service.find().sort({ sortOrder: 1, _id: 1 }).lean();
    res.json({ data });
  },
);

/** POST /api/v1/admin/services */
servicesAdminRouter.post("/", requirePermission("services.manage"), async (req, res) => {
  const { badge, ...rest } = parse(serviceBody, req.body);
  const created = await Service.create(badge ? { ...rest, badge } : rest).catch((err) => {
    if (err?.code === 11000) throw conflict("A service with this slug already exists");
    throw err;
  });
  await invalidateCatalog();
  res.status(201).json({ data: created });
});

/** PATCH /api/v1/admin/services/:id  (any subset of fields; badge: null removes it) */
servicesAdminRouter.patch("/:id", requirePermission("services.manage"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const body = parse(serviceBody.partial(), req.body);
  const sent = Object.fromEntries(Object.entries(body).filter(([k]) => k in (req.body ?? {})));
  const { badge, ...set } = sent as Record<string, unknown>;
  const update: Record<string, unknown> = { $set: set };
  if (badge === null) update.$unset = { badge: 1 };
  else if (badge) (update.$set as Record<string, unknown>).badge = badge;

  const service = await Service.findByIdAndUpdate(id, update, { new: true, runValidators: true }).lean();
  if (!service) throw notFound("Service");
  await invalidateCatalog();
  res.json({ data: service });
});
