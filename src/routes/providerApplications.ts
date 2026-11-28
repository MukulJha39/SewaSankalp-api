import { Router, type RequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { applicationSubmitLimiter, lookupLimiter } from "../middleware/rateLimit";
import { requirePhoneSession, sessionPhone } from "../middleware/phoneSession";
import {
  DOCUMENT_KINDS,
  ProviderApplication,
  type ApplicationStatus,
  type DocumentKind,
} from "../models/ProviderApplication";
import { getActiveServiceBySlug } from "../services/catalog";
import { deleteImages, storeImage, type StoredDocument } from "../services/documents";
import { HttpError, badRequest } from "../utils/errors";
import { parse } from "../utils/validate";
import { toPoint } from "../utils/geo";

export const providerApplicationsRouter = Router();

const MAX_FILE_BYTES = 6 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES, files: DOCUMENT_KINDS.length, fields: 10, fieldSize: 2_000 },
});
const receiveFiles = upload.fields(DOCUMENT_KINDS.map((name) => ({ name, maxCount: 1 })));

/** Turns multer's errors into the API's normal 400 responses. */
const parseUpload: RequestHandler = (req, res, next) => {
  receiveFiles(req, res, (err: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const message =
        err.code === "LIMIT_FILE_SIZE"
          ? "Each photo must be smaller than 6 MB"
          : err.code === "LIMIT_UNEXPECTED_FILE"
            ? "Unexpected file in upload"
            : err.message;
      return next(badRequest(message));
    }
    next(err);
  });
};

const LABELS: Record<DocumentKind, string> = {
  aadhaarFront: "Aadhaar front photo",
  aadhaarBack: "Aadhaar back photo",
  selfie: "Selfie",
};

/** serviceId = a catalog slug, or "other" together with serviceOther (free text). */
const OTHER = "other";
const body = z
  .object({
    name: z.string().trim().min(2, "Enter your full name").max(80),
    address: z.string().trim().min(10, "Enter your full address").max(300),
    serviceId: z.string().trim().toLowerCase().min(1, "Choose the service you want to provide").max(64),
    serviceOther: z.string().trim().max(80).optional(),
    language: z.enum(["hi", "en"]).default("hi"),
    // Optional: where they work from, if they shared their location. Multipart sends strings.
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    accuracyM: z.coerce.number().min(0).max(100_000).optional(),
    locationLabel: z.string().trim().max(160).optional(),
  })
  .refine((b) => (b.lat === undefined) === (b.lng === undefined), { path: ["lng"], message: "Incomplete location" })
  .refine((b) => b.serviceId !== OTHER || (b.serviceOther?.length ?? 0) >= 2, {
    path: ["serviceOther"],
    message: "Tell us which service you want to provide",
  });

async function resolveService(serviceId: string, serviceOther?: string) {
  if (serviceId === OTHER) return { other: serviceOther! };
  const service = await getActiveServiceBySlug(serviceId);
  if (!service) throw badRequest("Selected service is not available");
  return { slug: service.id, name: { hi: service.name.hi, en: service.name.en } };
}

/** Statuses in which the applicant may edit and resubmit. */
const EDITABLE: ApplicationStatus[] = ["pending", "rejected"];

/** What the applicant sees about their own application (never document ids or admin identities). */
function toPublic(a: {
  status: string;
  remark?: string | null;
  name: string;
  address: string;
  location?: unknown;
  service?: { slug?: string | null; name?: { hi?: string | null; en?: string | null } | null; other?: string | null } | null;
  submittedAt: Date;
  reviewedAt?: Date | null;
  submissionCount: number;
}) {
  return {
    status: a.status,
    remark: a.remark ?? null,
    name: a.name,
    address: a.address,
    hasLocation: !!a.location,
    service: a.service
      ? { id: a.service.slug ?? (a.service.other ? OTHER : null), name: a.service.name ?? null, other: a.service.other ?? null }
      : null,
    submittedAt: a.submittedAt,
    reviewedAt: a.reviewedAt ?? null,
    submissionCount: a.submissionCount,
    canResubmit: EDITABLE.includes(a.status as ApplicationStatus),
  };
}

/** GET /api/v1/provider-applications/me  (Authorization: Bearer <phone session token>) */
providerApplicationsRouter.get("/me", lookupLimiter, requirePhoneSession, async (_req, res) => {
  const app = await ProviderApplication.findOne({ phone: sessionPhone(res) }).lean();
  res.set("Cache-Control", "no-store");
  res.json({ data: app ? toPublic(app) : null });
});

/**
 * POST /api/v1/provider-applications  (multipart/form-data)
 * Fields: name, address, language; files: aadhaarFront, aadhaarBack, selfie.
 * First submission needs all three photos. A resubmission (after "pending" or
 * "rejected") keeps any photo that isn't uploaded again.
 */
providerApplicationsRouter.post("/", applicationSubmitLimiter, requirePhoneSession, parseUpload, async (req, res) => {
  const phone = sessionPhone(res);
  const { serviceId, serviceOther, lat, lng, accuracyM, locationLabel, ...fields } = parse(body, req.body);
  const location =
    lat !== undefined && lng !== undefined ? toPoint({ lat, lng, accuracyM, label: locationLabel }) : undefined;
  const service = await resolveService(serviceId, serviceOther);
  const files = (req.files ?? {}) as Partial<Record<DocumentKind, Express.Multer.File[]>>;

  const existing = await ProviderApplication.findOne({ phone }).lean();
  if (existing && !EDITABLE.includes(existing.status as ApplicationStatus)) {
    throw new HttpError(
      409,
      "APPLICATION_LOCKED",
      existing.status === "approved"
        ? "Your application is already approved"
        : "Your application is being reviewed. You can edit it if the team asks for changes.",
    );
  }
  const missing = DOCUMENT_KINDS.filter((k) => !files[k]?.[0] && !existing?.documents?.[k]);
  if (missing.length) throw badRequest(`Please add: ${missing.map((k) => LABELS[k]).join(", ")}`);

  // Store the new photos first; if anything later fails, remove them again.
  const stored: Partial<Record<DocumentKind, StoredDocument>> = {};
  try {
    for (const kind of DOCUMENT_KINDS) {
      const file = files[kind]?.[0];
      if (file) stored[kind] = await storeImage(file.buffer, LABELS[kind], { kind, phone });
    }

    const now = new Date();
    const historyEntry = { status: "submitted", at: now };
    let saved;
    if (!existing) {
      saved = await ProviderApplication.create({
        phone,
        ...fields,
        service,
        ...(location ? { location } : {}),
        documents: stored,
        status: "submitted",
        submittedAt: now,
        history: [historyEntry],
      });
    } else {
      const docUpdates = Object.fromEntries(Object.entries(stored).map(([k, v]) => [`documents.${k}`, v]));
      // Conditional on status, so a resubmit can't race with an admin's decision.
      saved = await ProviderApplication.findOneAndUpdate(
        { _id: existing._id, status: { $in: EDITABLE } },
        {
          // A resubmission without a location keeps the one shared earlier.
          $set: { ...fields, service, ...(location ? { location } : {}), ...docUpdates, status: "submitted", submittedAt: now },
          $unset: { remark: 1 },
          $inc: { submissionCount: 1 },
          $push: { history: historyEntry },
        },
        { new: true },
      ).lean();
      if (!saved) throw new HttpError(409, "APPLICATION_LOCKED", "Your application changed meanwhile. Please reload.");
      // Replaced photos are no longer referenced.
      const replaced = Object.keys(stored).map((k) => existing.documents[k as DocumentKind].fileId);
      await deleteImages(replaced);
    }
    res.status(existing ? 200 : 201).json({ data: toPublic(saved) });
  } catch (err) {
    await deleteImages(Object.values(stored).map((d) => d.fileId));
    if ((err as { code?: number }).code === 11000) {
      throw new HttpError(409, "APPLICATION_EXISTS", "An application for this number already exists. Please reload.");
    }
    throw err;
  }
});
