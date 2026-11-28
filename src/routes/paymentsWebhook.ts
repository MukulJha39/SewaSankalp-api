import type { RequestHandler } from "express";
import { Booking } from "../models/Booking";
import { ensureCaptured, markBookingPaid } from "../services/bookingPayments";
import { bookingFees, verifyWebhookSignature } from "../services/razorpay";
import { logger } from "../utils/logger";

type WebhookEvent = {
  event: string;
  payload?: {
    payment?: { entity?: { id: string; order_id: string; amount: number; currency: string; status: string; method?: string } };
  };
};

const HANDLED = new Set(["payment.captured", "payment.authorized", "order.paid"]);

/**
 * POST /api/v1/payments/razorpay/webhook  (raw JSON body; mounted before express.json)
 * Razorpay calls this for payment.captured / order.paid, so bookings get marked
 * paid even if the customer closed the page before our checkout callback ran.
 */
export const razorpayWebhook: RequestHandler = async (req, res) => {
  const signature = req.get("X-Razorpay-Signature") ?? "";
  const raw = req.body as Buffer;
  if (!Buffer.isBuffer(raw) || !verifyWebhookSignature(raw, signature)) {
    res.status(400).json({ error: { code: "INVALID_SIGNATURE", message: "Invalid webhook signature" } });
    return;
  }

  let event: WebhookEvent;
  try {
    event = JSON.parse(raw.toString("utf8")) as WebhookEvent;
  } catch {
    res.status(400).json({ error: { code: "BAD_JSON", message: "Invalid JSON" } });
    return;
  }

  const p = event.payload?.payment?.entity;
  if (HANDLED.has(event.event) && p?.order_id) {
    try {
      const booking = await Booking.findOne({ "payment.razorpayOrderId": p.order_id }).select("payment").lean();
      const amount = booking?.payment?.amount ?? bookingFees().amount;
      const ok = await ensureCaptured(
        {
          id: p.id,
          order_id: p.order_id,
          amount: p.amount,
          currency: p.currency,
          status: p.status as "captured" | "authorized",
          method: p.method,
        },
        Math.round(amount * 100),
      );
      if (ok) await markBookingPaid(p.order_id, p.id, p.method);
    } catch (err) {
      // A 5xx makes Razorpay retry later.
      logger.error({ err, event: event.event }, "Webhook processing failed");
      res.status(500).json({ error: { code: "INTERNAL", message: "Try again" } });
      return;
    }
  }
  // Acknowledge everything else so Razorpay stops retrying.
  res.json({ ok: true });
};
