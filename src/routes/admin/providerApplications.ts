import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { currentAdmin, requirePermission } from "../../middleware/auth";
import {
  APPLICATION_STATUSES,
  DOCUMENT_KINDS,
  ProviderApplication,
  REVIEW_DECISIONS,
} from "../../models/ProviderApplication";
import { Provider } from "../../models/Provider";
import { openImage } from "../../services/documents";
import { HttpError, notFound } from "../../utils/errors";
import { objectId, parse } from "../../utils/validate";

export const providerApplicationsAdminRouter = Router();

const listQuery = z.object({
  status: z.enum(APPLICATION_STATUSES).optional(),
  // Exact phone number, or part of a name.
  q: z.string().trim().max(60).optional(),
  cursor: objectId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/** GET /api/v1/admin/provider-applications?status=submitted&q=&cursor=&limit= */
providerApplicationsAdminRouter.get("/", requirePermission("applications.view"), async (req, res) => {
  const { status, q, cursor, limit } = parse(listQuery, req.query);
  const filter: Record<string, unknown> = {};
  if (status) filter.status = status;
  if (cursor) filter._id = { $lt: new Types.ObjectId(cursor) };
  if (q) {
    const digits = q.replace(/[\s-]/g, "");
    filter.$or = /^\+?\d{6,}$/.test(digits)
      ? [{ phone: digits }]
      : [{ name: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") }];
  }
  const rows = await ProviderApplication.find(filter).sort({ _id: -1 }).limit(limit + 1).select("-history").lean();
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  res.set("Cache-Control", "no-store");
  res.json({ data, page: { limit, hasMore, nextCursor: hasMore ? String(data.at(-1)!._id) : null } });
});

/** GET /api/v1/admin/provider-applications/counts -> { submitted, pending, approved, rejected } */
providerApplicationsAdminRouter.get("/counts", requirePermission("applications.view"), async (_req, res) => {
  const rows = await ProviderApplication.aggregate<{ _id: string; n: number }>([{ $group: { _id: "$status", n: { $sum: 1 } } }]);
  const counts = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, rows.find((r) => r._id === s)?.n ?? 0]));
  res.set("Cache-Control", "no-store");
  res.json({ data: counts });
});

/** GET /api/v1/admin/provider-applications/:id */
providerApplicationsAdminRouter.get("/:id", requirePermission("applications.view"), async (req, res) => {
  const app = await ProviderApplication.findById(parse(objectId, req.params.id)).lean();
  if (!app) throw notFound("Application");
  res.set("Cache-Control", "no-store");
  res.json({ data: app });
});

/** GET /api/v1/admin/provider-applications/:id/documents/:kind  -> the image bytes */
providerApplicationsAdminRouter.get("/:id/documents/:kind", requirePermission("applications.view"), async (req, res) => {
  const kind = parse(z.enum(DOCUMENT_KINDS), req.params.kind);
  const app = await ProviderApplication.findById(parse(objectId, req.params.id)).select("documents").lean();
  const doc = app?.documents?.[kind];
  if (!doc) throw notFound("Document");

  res.set({
    "Content-Type": doc.contentType,
    "Content-Length": String(doc.size),
    // Identity documents: never cache in shared or browser caches.
    "Cache-Control": "private, no-store",
    "Content-Disposition": "inline",
  });
  const stream = openImage(doc.fileId);
  stream.on("error", (err) => {
    if (!res.headersSent) res.status(404).json({ error: { code: "NOT_FOUND", message: "Document not found" } });
    else res.destroy(err);
  });
  stream.pipe(res);
});

const reviewBody = z
  .object({
    decision: z.enum(REVIEW_DECISIONS),
    remark: z.string().trim().max(500).optional(),
  })
  .refine((b) => b.decision === "approved" || (b.remark?.length ?? 0) >= 5, {
    path: ["remark"],
    message: "Tell the applicant what to fix or why (at least 5 characters)",
  });

/**
 * POST /api/v1/admin/provider-applications/:id/review { decision, remark }
 * approved -> the person is added to (or linked with) the service providers list.
 * pending / rejected -> the remark is shown to the applicant, who can fix and resubmit.
 */
providerApplicationsAdminRouter.post("/:id/review", requirePermission("applications.review"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const { decision, remark } = parse(reviewBody, req.body);
  const admin = currentAdmin(res);

  const app = await ProviderApplication.findById(id).lean();
  if (!app) throw notFound("Application");
  if (app.status !== "submitted" && app.status !== "pending") {
    throw new HttpError(409, "NOT_REVIEWABLE", `This application is already ${app.status}`);
  }

  let providerId: Types.ObjectId | undefined;
  if (decision === "approved") {
    const slug = app.service?.slug ?? undefined;
    const otherNote = app.service?.other ? ` Wants to provide (not in catalog): ${app.service.other}.` : "";
    const existing = await Provider.findOne({ phone: app.phone }).select("_id").lean();
    const location = app.location?.coordinates?.length === 2 ? app.location : undefined;
    if (existing) {
      providerId = existing._id;
      if (slug) await Provider.updateOne({ _id: existing._id }, { $addToSet: { services: slug } });
      // Only fill a missing location; never overwrite one an admin set.
      if (location) await Provider.updateOne({ _id: existing._id, location: { $exists: false } }, { $set: { location } });
    } else {
      providerId = (
        await Provider.create({
          name: app.name,
          phone: app.phone,
          services: slug ? [slug] : [],
          localities: [],
          ...(location ? { location } : {}),
          notes: `Joined through the website application. Address: ${app.address}.${otherNote}`.slice(0, 500),
          isActive: true,
        })
      )._id;
    }
  }

  const now = new Date();
  const updated = await ProviderApplication.findOneAndUpdate(
    // Conditional on the status we checked, so two reviewers can't both decide.
    { _id: id, status: app.status },
    {
      $set: {
        status: decision,
        reviewedAt: now,
        reviewedBy: admin.id,
        reviewedByName: admin.name,
        ...(remark ? { remark } : {}),
        ...(providerId ? { providerId } : {}),
      },
      ...(remark ? {} : { $unset: { remark: 1 } }),
      $push: { history: { status: decision, at: now, byName: admin.name, ...(remark ? { remark } : {}) } },
    },
    { new: true },
  ).lean();
  if (!updated) throw new HttpError(409, "CONFLICT", "Someone else just reviewed this application. Reload to see it.");
  res.json({ data: updated });
});
