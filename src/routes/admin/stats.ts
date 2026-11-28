import { Router } from "express";
import { Types } from "mongoose";
import { Booking, BOOKING_STATUSES } from "../../models/Booking";
import { Provider } from "../../models/Provider";
import { Service } from "../../models/Service";
import { currentAdmin, requirePermission } from "../../middleware/auth";
import { indiaMidnightInstant } from "../../utils/time";

export const statsRouter = Router();

/** GET /api/v1/admin/stats — everything the dashboard needs in one call. */
statsRouter.get("/", requirePermission("dashboard.view"), async (_req, res) => {
  const admin = currentAdmin(res);
  // ObjectIds start with a timestamp, so "created since X" is an _id range scan
  // on the primary index — no extra createdAt index needed.
  const sinceToday = Types.ObjectId.createFromTime(Math.floor(indiaMidnightInstant().getTime() / 1000));
  const since30d = Types.ObjectId.createFromTime(Math.floor((Date.now() - 30 * 86_400_000) / 1000));

  const [statusCounts, today, byService, activeProviders, activeServices] = await Promise.all([
    // One indexed count per status (uses {status, _id}) instead of a full-collection $group.
    Promise.all(BOOKING_STATUSES.map((s) => Booking.countDocuments({ status: s }))),
    Booking.countDocuments({ _id: { $gte: sinceToday } }),
    Booking.aggregate<{ _id: string; name: string; count: number }>([
      { $match: { _id: { $gte: since30d } } },
      { $group: { _id: "$service.slug", name: { $first: "$service.name.en" }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Provider.countDocuments({ isActive: true }),
    Service.countDocuments({ isActive: true }),
  ]);

  const byStatus = Object.fromEntries(BOOKING_STATUSES.map((s, i) => [s, statusCounts[i]]));
  const canSeeRequests = admin.isSuperAdmin || admin.permissions.includes("bookings.view");
  const recentPending = canSeeRequests
    ? await Booking.find({ status: "pending" })
        .sort({ _id: -1 })
        .limit(6)
        .select("reference service customer scheduledDate timeSlot status createdAt")
        .lean()
    : [];

  res.json({
    data: {
      bookings: { total: statusCounts.reduce((a, b) => a + b, 0), today, byStatus },
      requestsByService30d: byService.map((s) => ({ slug: s._id, name: s.name, count: s.count })),
      activeProviders,
      activeServices,
      recentPending,
    },
  });
});
