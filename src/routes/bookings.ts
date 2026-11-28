import { Router } from "express";
import { z } from "zod";
import { Booking, TIME_SLOTS } from "../models/Booking";
import { bookingLimiter, lookupLimiter } from "../middleware/rateLimit";
import { getActiveServiceBySlug } from "../services/catalog";
import { isPhoneVerified } from "../services/phoneVerification";
import { HttpError, badRequest, notFound } from "../utils/errors";
import { bookingReference } from "../utils/reference";
import { parse, phone } from "../utils/validate";
import { todayInIndia } from "../utils/time";
import { env } from "../config/env";
import { bookingFees, createOrder, fetchPayment, paymentsEnabled, verifyCheckoutSignature } from "../services/razorpay";
import { ensureCaptured, markBookingPaid } from "../services/bookingPayments";
import { locationInput, toPoint } from "../utils/geo";

export const bookingsRouter = Router();

const MAX_DAYS_AHEAD = 90;

const createBody = z.object({
  serviceId: z.string().trim().min(1).max(64), // the service slug, e.g. "electrician"
  name: z.string().trim().min(2).max(80),
  phone,
  locality: z.string().trim().min(2).max(120),
  date: z.iso.date(), // "YYYY-MM-DD" from <input type="date">
  timeSlot: z.enum(TIME_SLOTS),
  language: z.enum(["hi", "en"]).default("hi"),
  // Present when the customer allowed location access.
  location: locationInput.optional(),
});

const idempotencyKey = z.string().trim().min(8).max(100).optional();

/** Public view of a booking — never echoes the phone number back. */
function toPublic(b: {
  reference: string;
  status: string;
  service: { slug: string; name: { hi: string; en: string }; price: number };
  scheduledDate: Date;
  timeSlot: string;
  createdAt: Date;
  payment?: { status?: string | null; amount: number; platformFee: number; convenienceFee: number; paidAt?: Date | null } | null;
}) {
  return {
    reference: b.reference,
    status: b.status,
    payment: b.payment
      ? {
          status: b.payment.status ?? "unpaid",
          amount: b.payment.amount,
          platformFee: b.payment.platformFee,
          convenienceFee: b.payment.convenienceFee,
          paidAt: b.payment.paidAt ?? null,
        }
      : null,
    service: { id: b.service.slug, name: b.service.name, price: b.service.price },
    date: b.scheduledDate.toISOString().slice(0, 10),
    timeSlot: b.timeSlot,
    createdAt: b.createdAt,
  };
}


/**
 * POST /api/v1/bookings
 * Header (optional, recommended): Idempotency-Key: <uuid generated once per form submit>
 */
bookingsRouter.post("/", bookingLimiter, async (req, res) => {
  const body = parse(createBody, req.body);
  const key = parse(idempotencyKey, req.get("Idempotency-Key"));

  const today = todayInIndia();
  const maxDate = new Date(Date.parse(today) + MAX_DAYS_AHEAD * 86_400_000).toISOString().slice(0, 10);
  if (body.date < today) throw badRequest("Booking date cannot be in the past");
  if (body.date > maxDate) throw badRequest(`Bookings can be made up to ${MAX_DAYS_AHEAD} days ahead`);

  // Served from the in-memory catalog: no extra DB read on the write path.
  const service = await getActiveServiceBySlug(body.serviceId.toLowerCase());
  if (!service) throw badRequest("Selected service is not available");

  if (key) {
    const existing = await Booking.findOne({ idempotencyKey: key }).lean();
    if (existing) {
      res.status(200).json({ data: toPublic(existing) });
      return;
    }
  }

  // New numbers must be verified by OTP first (POST /api/v1/phone/otp + /verify).
  if (!(await isPhoneVerified(body.phone))) {
    throw new HttpError(403, "PHONE_NOT_VERIFIED", "Please verify your mobile number before booking");
  }

  const doc = {
    service: { id: service._id, slug: service.id, name: service.name, price: service.price },
    customer: {
      name: body.name,
      phone: body.phone,
      locality: body.locality,
      ...(body.location ? { location: toPoint(body.location) } : {}),
    },
    scheduledDate: new Date(`${body.date}T00:00:00.000Z`),
    timeSlot: body.timeSlot,
    language: body.language,
    // The fee is due online before an admin can confirm the booking.
    payment: { status: "unpaid" as const, ...bookingFees() },
    ...(key ? { idempotencyKey: key } : {}),
  };

  // A reference collision is astronomically unlikely, but retry rather than 500.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const created = await Booking.create({ ...doc, reference: bookingReference() });
      res.status(201).location(`/api/v1/bookings/${created.reference}`).json({ data: toPublic(created) });
      return;
    } catch (err: unknown) {
      const e = err as { code?: number; keyPattern?: Record<string, unknown> };
      if (e.code !== 11000) throw err;
      if (e.keyPattern?.idempotencyKey) {
        // Two identical requests raced; return the one that won.
        const winner = await Booking.findOne({ idempotencyKey: key }).lean();
        if (winner) {
          res.status(200).json({ data: toPublic(winner) });
          return;
        }
      }
      if (!e.keyPattern?.reference) throw err;
    }
  }
  throw new Error("Could not allocate a booking reference");
});

/** GET /api/v1/bookings/fees -> what the customer pays online per booking. */
bookingsRouter.get("/fees", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json({ data: { ...bookingFees(), paymentsEnabled: paymentsEnabled() } });
});

const ownerBody = z.object({ phone });

/** Finds a booking by reference + the phone used to book (so a reference alone isn't enough). */
async function ownedBooking(reference: unknown, p: string) {
  const ref = parse(z.string().trim().min(3).max(20), reference).toUpperCase();
  const booking = await Booking.findOne({ reference: ref, "customer.phone": p }).lean();
  if (!booking) throw notFound("Booking");
  return booking;
}

/**
 * POST /api/v1/bookings/:reference/payment/order { phone }
 * Creates (or reuses) the Razorpay order for this booking's fee and returns what
 * Razorpay Checkout needs. The key id is public by design; the secret never leaves the server.
 */
bookingsRouter.post("/:reference/payment/order", lookupLimiter, async (req, res) => {
  const { phone: p } = parse(ownerBody, req.body);
  const booking = await ownedBooking(req.params.reference, p);
  if (!booking.payment) throw new HttpError(409, "NO_PAYMENT_DUE", "No online payment is needed for this booking");
  if (booking.payment.status === "paid") throw new HttpError(409, "ALREADY_PAID", "This booking is already paid");
  if (booking.status === "rejected" || booking.status === "completed") {
    throw new HttpError(409, "NOT_PAYABLE", `This booking is ${booking.status}`);
  }

  let orderId = booking.payment.razorpayOrderId;
  if (!orderId) {
    const order = await createOrder(booking.payment.amount, booking.reference, {
      booking: booking.reference,
      service: booking.service.slug,
    });
    // Only set if still unset, so two parallel clicks end up sharing one order.
    await Booking.updateOne(
      { _id: booking._id, "payment.razorpayOrderId": { $exists: false } },
      { $set: { "payment.razorpayOrderId": order.id } },
    );
    const saved = await Booking.findById(booking._id).select("payment.razorpayOrderId").lean();
    orderId = saved?.payment?.razorpayOrderId ?? order.id;
  }

  res.set("Cache-Control", "no-store");
  res.json({
    data: {
      keyId: env.RAZORPAY_KEY_ID,
      orderId,
      amount: Math.round(booking.payment.amount * 100), // paise
      currency: "INR",
      platformFee: booking.payment.platformFee,
      convenienceFee: booking.payment.convenienceFee,
      prefill: { name: booking.customer.name, contact: booking.customer.phone },
    },
  });
});

const verifyBody = z.object({
  phone,
  razorpayOrderId: z.string().trim().min(5).max(64),
  razorpayPaymentId: z.string().trim().min(5).max(64),
  razorpaySignature: z.string().trim().min(10).max(256),
});

/**
 * POST /api/v1/bookings/:reference/payment/verify
 * Called with what Razorpay Checkout hands back on success. The signature proves
 * the values came from Razorpay; only then is the booking marked paid.
 */
bookingsRouter.post("/:reference/payment/verify", lookupLimiter, async (req, res) => {
  const body = parse(verifyBody, req.body);
  const booking = await ownedBooking(req.params.reference, body.phone);
  if (!booking.payment?.razorpayOrderId || booking.payment.razorpayOrderId !== body.razorpayOrderId) {
    throw badRequest("This payment doesn't belong to this booking");
  }
  if (!verifyCheckoutSignature(body.razorpayOrderId, body.razorpayPaymentId, body.razorpaySignature)) {
    throw new HttpError(
      400,
      "INVALID_SIGNATURE",
      "We couldn't verify this payment. If money was deducted, it will be confirmed shortly.",
    );
  }

  // Signature is valid. Make sure the money is captured (accounts without auto-capture
  // would otherwise auto-refund it), then record the payment.
  let method: string | undefined;
  try {
    const p = await fetchPayment(body.razorpayPaymentId);
    method = p.method;
    await ensureCaptured(p, Math.round(booking.payment.amount * 100));
  } catch (err) {
    // The signature already proves payment; the webhook / admin check will catch up on capture.
    req.log?.warn({ err }, "Couldn't confirm capture after a verified checkout");
  }
  await markBookingPaid(body.razorpayOrderId, body.razorpayPaymentId, method);

  const fresh = await Booking.findById(booking._id).lean();
  res.set("Cache-Control", "no-store");
  res.json({ data: toPublic(fresh!) });
});

/**
 * GET /api/v1/bookings/:reference?phone=9876543210
 * Customer checks their booking status. Requires the phone used to book, so
 * references alone can't be used to read other people's bookings.
 */
bookingsRouter.get("/:reference", lookupLimiter, async (req, res) => {
  const { phone: p } = parse(z.object({ phone }), req.query);
  const reference = parse(z.string().trim().max(20), req.params.reference).toUpperCase();
  const booking = await Booking.findOne({ reference, "customer.phone": p })
    .select("reference status service scheduledDate timeSlot createdAt payment")
    .lean();
  if (!booking) throw notFound("Booking");
  res.set("Cache-Control", "no-store");
  res.json({ data: toPublic(booking) });
});
