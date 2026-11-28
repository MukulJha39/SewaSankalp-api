import { Router } from "express";
import { z } from "zod";
import { Provider } from "../../models/Provider";
import { Service } from "../../models/Service";
import { requirePermission } from "../../middleware/auth";
import { badRequest, conflict, notFound } from "../../utils/errors";
import { objectId, parse, phone } from "../../utils/validate";
import { locationInput, toPoint } from "../../utils/geo";

export const providersRouter = Router();

const listQuery = z.object({
  service: z.string().trim().max(64).optional(),
  q: z.string().trim().max(60).optional(),
  status: z.enum(["active", "inactive", "all"]).default("all"),
});

/** GET /api/v1/admin/providers?service=cook&q=ram&status=active */
providersRouter.get("/", requirePermission("providers.view", "bookings.approve"), async (req, res) => {
  const { service, q, status } = parse(listQuery, req.query);
  const filter: Record<string, unknown> = {};
  if (service) filter.services = service;
  if (status !== "all") filter.isActive = status === "active";
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: rx }, { phone: rx }, { localities: rx }];
  }
  const data = await Provider.find(filter).sort({ isActive: -1, name: 1 }).limit(500).lean();
  res.json({ data });
});

const providerBody = z.object({
  name: z.string().trim().min(2).max(80),
  phone,
  services: z.array(z.string().trim().toLowerCase()).min(1, "Pick at least one service").max(20),
  localities: z
    .array(z.string().trim().toLowerCase().min(2).max(60))
    .max(30)
    .default([])
    .transform((l) => [...new Set(l)]),
  experienceYears: z.number().int().min(0).max(60).default(0),
  rating: z.number().min(0).max(5).default(0),
  notes: z.string().trim().max(500).default(""),
  isActive: z.boolean().default(true),
  // Work location (centre of their 5 km service radius). null removes it.
  location: locationInput.nullable().optional(),
});

async function assertServicesExist(slugs: string[]) {
  const found = await Service.find({ slug: { $in: slugs } }).distinct("slug");
  const missing = slugs.filter((s) => !found.includes(s));
  if (missing.length) throw badRequest(`Unknown service(s): ${missing.join(", ")}`);
}

function duplicatePhone(err: unknown): never {
  if ((err as { code?: number }).code === 11000) throw conflict("A provider with this phone number already exists");
  throw err;
}

/** POST /api/v1/admin/providers */
providersRouter.post("/", requirePermission("providers.manage"), async (req, res) => {
  const body = parse(providerBody, req.body);
  await assertServicesExist(body.services);
  const { location, ...rest } = body;
  const created = await Provider.create({ ...rest, ...(location ? { location: toPoint(location) } : {}) }).catch(
    duplicatePhone,
  );
  res.status(201).json({ data: created });
});

/** PATCH /api/v1/admin/providers/:id  (any subset of fields) */
providersRouter.patch("/:id", requirePermission("providers.manage"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const parsed = parse(providerBody.partial(), req.body);
  // .partial() still fills defaults; only update keys the client actually sent.
  const update: Record<string, unknown> = Object.fromEntries(Object.entries(parsed).filter(([k]) => k in (req.body ?? {})));
  if (update.services) await assertServicesExist(update.services as string[]);
  const ops: Record<string, unknown> = {};
  if ("location" in update) {
    const loc = update.location as Parameters<typeof toPoint>[0] | null;
    delete update.location;
    if (loc) update.location = toPoint(loc);
    else ops.$unset = { location: 1 };
  }
  const provider = await Provider.findByIdAndUpdate(id, { $set: update, ...ops }, { new: true, runValidators: true })
    .lean()
    .catch(duplicatePhone);
  if (!provider) throw notFound("Provider");
  res.json({ data: provider });
});
