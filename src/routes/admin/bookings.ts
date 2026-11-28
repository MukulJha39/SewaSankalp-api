import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import { Booking, BOOKING_STATUSES, type BookingStatus } from "../../models/Booking";
import { Provider } from "../../models/Provider";
import { currentAdmin, requirePermission } from "../../middleware/auth";
import { badRequest, HttpError, notFound } from "../../utils/errors";
import { objectId, parse } from "../../utils/validate";
import { indiaDayStart } from "../../utils/time";
import { reconcileOrder } from "../../services/bookingPayments";
import { NEARBY_RADIUS_KM, distanceKm } from "../../utils/geo";

export const bookingsAdminRouter = Router();

const listQuery = z.object({
  status: z.enum(BOOKING_STATUSES).optional(),
  service: z.string().trim().max(64).optional(),
  providerId: objectId.optional(),
  // Exact match on reference (SS-XXXXXXXX) or phone number.
  q: z.string().trim().max(32).optional(),
  // Cursor = _id of the last item of the previous page. Unlike skip/offset this
  // stays O(limit) however deep you page into millions of bookings.
  cursor: objectId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  payment: z.enum(["paid", "unpaid"]).optional(),
});

/** GET /api/v1/admin/bookings?status=pending&service=cook&q=&cursor=&limit= */
bookingsAdminRouter.get("/", requirePermission("bookings.view"), async (req, res) => {
  const { status, service, providerId, q, cursor, limit, payment } = parse(listQuery, req.query);
  const filter: Record<string, unknown> = {};
  if (payment) filter["payment.status"] = payment;
  if (status) filter.status = status;
  if (service) filter["service.slug"] = service;
  if (providerId) filter["assignment.providerId"] = new Types.ObjectId(providerId);
  if (cursor) filter._id = { $lt: new Types.ObjectId(cursor) };
  if (q) {
    if (/^SS-/i.test(q)) filter.reference = q.toUpperCase();
    else filter["customer.phone"] = q.replace(/[\s-]/g, "");
  }

  const rows = await Booking.find(filter).sort({ _id: -1 }).limit(limit + 1).select("-history -idempotencyKey").lean();
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  res.set("Cache-Control", "no-store");
  res.json({ data, page: { limit, hasMore, nextCursor: hasMore ? String(data.at(-1)!._id) : null } });
});

/** GET /api/v1/admin/bookings/:id */
bookingsAdminRouter.get("/:id", requirePermission("bookings.view"), async (req, res) => {
  const booking = await Booking.findById(parse(objectId, req.params.id)).select("-idempotencyKey").lean();
  if (!booking) throw notFound("Request");
  res.json({ data: booking });
});

function localityMatches(requestLocality: string, providerLocalities: string[]): boolean {
  const loc = requestLocality.toLowerCase();
  return providerLocalities.some((l) => l && (loc.includes(l) || l.includes(loc)));
}

/**
 * GET /api/v1/admin/bookings/:id/suggestions
 * Providers who offer this service, ranked: free in that slot first, then those
 * covering the customer's area, then the least busy, then the best rated.
 */
bookingsAdminRouter.get("/:id/suggestions", requirePermission("bookings.approve"), async (req, res) => {
  const booking = await Booking.findById(parse(objectId, req.params.id)).lean();
  if (!booking) throw notFound("Request");

  const providers = await Provider.find({ services: booking.service.slug, isActive: true }).lean();
  const ids = providers.map((p) => p._id);

  const [busyIds, loads] = await Promise.all([
    Booking.distinct("assignment.providerId", {
      _id: { $ne: booking._id },
      status: "approved",
      scheduledDate: booking.scheduledDate,
      timeSlot: booking.timeSlot,
      "assignment.providerId": { $in: ids },
    }),
    Booking.aggregate<{ _id: Types.ObjectId; n: number }>([
      { $match: { status: "approved", "assignment.providerId": { $in: ids }, scheduledDate: { $gte: indiaDayStart() } } },
      { $group: { _id: "$assignment.providerId", n: { $sum: 1 } } },
    ]),
  ]);
  const busy = new Set(busyIds.map(String));
  const load = new Map(loads.map((l) => [String(l._id), l.n]));

  const customerPoint = booking.customer.location?.coordinates;
  const data = providers
    .map((p) => {
      const km =
        customerPoint?.length === 2 && p.location?.coordinates?.length === 2
          ? Math.round(distanceKm(customerPoint, p.location.coordinates) * 10) / 10
          : null;
      return {
        ...p,
        distanceKm: km,
        // GPS distance beats text matching when we have it.
        localityMatch: km !== null ? km <= NEARBY_RADIUS_KM : localityMatches(booking.customer.locality, p.localities),
        busy: busy.has(String(p._id)),
        upcomingJobs: load.get(String(p._id)) ?? 0,
        isCurrent: String(booking.assignment?.providerId ?? "") === String(p._id),
      };
    })
    .sort(
      (a, b) =>
        Number(a.busy) - Number(b.busy) ||
        Number(b.localityMatch) - Number(a.localityMatch) ||
        (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) ||
        a.upcomingJobs - b.upcomingJobs ||
        (b.rating ?? 0) - (a.rating ?? 0),
    );
  res.json({ data });
});

/** Atomically move a request between statuses; fails if someone else changed it first. */
async function transition(
  id: string,
  from: BookingStatus[],
  to: BookingStatus,
  byName: string,
  extra: { set?: Record<string, unknown>; unset?: Record<string, 1>; note?: string },
) {
  const update: Record<string, unknown> = {
    $set: { status: to, ...extra.set },
    $push: { history: { status: to, at: new Date(), byName, ...(extra.note ? { note: extra.note } : {}) } },
  };
  if (extra.unset) update.$unset = extra.unset;
  const updated = await Booking.findOneAndUpdate({ _id: id, status: { $in: from } }, update, {
    new: true,
    runValidators: true,
  })
    .select("-idempotencyKey")
    .lean();
  if (updated) return updated;
  const exists = await Booking.exists({ _id: id });
  if (!exists) throw notFound("Request");
  throw new HttpError(409, "INVALID_STATE", `This request can't be moved to "${to}" from its current status`);
}

const approveBody = z.object({
  providerId: objectId,
  note: z.string().trim().max(500).optional(),
  // Assign even if the provider already has a job in the same slot.
  force: z.boolean().default(false),
});

/** POST /api/v1/admin/bookings/:id/approve { providerId, note?, force? } — also used to re-assign. */
bookingsAdminRouter.post("/:id/approve", requirePermission("bookings.approve"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const { providerId, note, force } = parse(approveBody, req.body);
  const admin = currentAdmin(res);

  const booking = await Booking.findById(id).select("service scheduledDate timeSlot status payment").lean();
  if (!booking) throw notFound("Request");
  // Confirming needs the online booking fee (bookings from before fees existed have no payment record).
  if (booking.payment && booking.payment.status !== "paid") {
    throw new HttpError(
      409,
      "PAYMENT_PENDING",
      `The customer hasn't paid the ₹${booking.payment.amount} booking fee yet. Use "Check payment" if they say they paid.`,
    );
  }
  const provider = await Provider.findOne({ _id: providerId, isActive: true }).lean();
  if (!provider) throw badRequest("Provider not found or inactive");
  if (!provider.services.includes(booking.service.slug)) {
    throw badRequest(`${provider.name} doesn't offer this service`);
  }

  if (!force) {
    const clash = await Booking.exists({
      _id: { $ne: booking._id },
      status: "approved",
      "assignment.providerId": provider._id,
      scheduledDate: booking.scheduledDate,
      timeSlot: booking.timeSlot,
    });
    if (clash) {
      throw new HttpError(409, "PROVIDER_BUSY", `${provider.name} already has a job in this time slot`);
    }
  }

  const updated = await transition(id, ["pending", "approved"], "approved", admin.name, {
    set: {
      assignment: {
        providerId: provider._id,
        name: provider.name,
        phone: provider.phone,
        assignedAt: new Date(),
        assignedBy: new Types.ObjectId(admin.id),
        assignedByName: admin.name,
      },
      ...(note ? { adminNote: note } : {}),
    },
    unset: { rejectionReason: 1 },
    note: `Assigned to ${provider.name}${note ? ` — ${note}` : ""}`,
  });
  res.json({ data: updated });
});

/**
 * POST /api/v1/admin/bookings/:id/payment/check
 * Asks Razorpay directly whether the customer paid (e.g. they closed the page and no webhook arrived).
 */
bookingsAdminRouter.post("/:id/payment/check", requirePermission("bookings.view"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const booking = await Booking.findById(id).select("payment").lean();
  if (!booking) throw notFound("Request");
  if (booking.payment?.status !== "paid" && booking.payment?.razorpayOrderId) {
    await reconcileOrder(booking.payment.razorpayOrderId, booking.payment.amount);
  }
  const fresh = await Booking.findById(id).select("-idempotencyKey").lean();
  res.json({ data: fresh });
});

/** POST /api/v1/admin/bookings/:id/reject { reason } */
bookingsAdminRouter.post("/:id/reject", requirePermission("bookings.approve"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const { reason } = parse(z.object({ reason: z.string().trim().min(3, "Please give a reason").max(500) }), req.body);
  const updated = await transition(id, ["pending", "approved"], "rejected", currentAdmin(res).name, {
    set: { rejectionReason: reason },
    unset: { assignment: 1 },
    note: reason,
  });
  res.json({ data: updated });
});

/** POST /api/v1/admin/bookings/:id/complete { note? } */
bookingsAdminRouter.post("/:id/complete", requirePermission("bookings.approve"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const { note } = parse(z.object({ note: z.string().trim().max(500).optional() }), req.body ?? {});
  const updated = await transition(id, ["approved"], "completed", currentAdmin(res).name, { note });
  res.json({ data: updated });
});

/** PATCH /api/v1/admin/bookings/:id { adminNote } */
bookingsAdminRouter.patch("/:id", requirePermission("bookings.approve"), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const { adminNote } = parse(z.object({ adminNote: z.string().trim().max(500) }), req.body);
  const updated = await Booking.findByIdAndUpdate(id, { $set: { adminNote } }, { new: true })
    .select("-idempotencyKey")
    .lean();
  if (!updated) throw notFound("Request");
  res.json({ data: updated });
});
