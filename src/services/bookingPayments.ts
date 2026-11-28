import { Booking } from "../models/Booking";
import { logger } from "../utils/logger";
import { capturePayment, fetchOrderPayments, type RazorpayPayment } from "./razorpay";

/**
 * Marks a booking's fee as paid. Safe to call repeatedly and from several places
 * (checkout callback, webhook, admin "check payment"): only the first call changes anything.
 */
export async function markBookingPaid(orderId: string, paymentId: string, method?: string): Promise<boolean> {
  const booking = await Booking.findOne({ "payment.razorpayOrderId": orderId }).select("status payment").lean();
  if (!booking?.payment) return false;
  const res = await Booking.updateOne(
    { _id: booking._id, "payment.status": { $ne: "paid" } },
    {
      $set: {
        "payment.status": "paid",
        "payment.razorpayPaymentId": paymentId,
        "payment.paidAt": new Date(),
        ...(method ? { "payment.method": method } : {}),
      },
      $push: {
        history: {
          status: booking.status,
          at: new Date(),
          byName: "Customer",
          note: `Paid ₹${booking.payment.amount} booking fee online${method ? ` (${method})` : ""} · ${paymentId}`,
        },
      },
    },
  );
  if (res.modifiedCount) logger.info({ orderId, paymentId }, "Booking fee paid");
  return true;
}

/** Captures an authorized payment for the expected amount; returns true if it's (now) captured. */
export async function ensureCaptured(p: RazorpayPayment, expectedPaise: number): Promise<boolean> {
  if (p.amount !== expectedPaise || p.currency !== "INR") {
    logger.warn({ paymentId: p.id, amount: p.amount }, "Payment amount doesn't match the booking fee");
    return false;
  }
  if (p.status === "captured") return true;
  if (p.status !== "authorized") return false;
  const captured = await capturePayment(p.id, expectedPaise);
  return captured.status === "captured";
}

/**
 * Asks Razorpay whether any payment on this order went through (for when the
 * customer closed the page and no webhook arrived). Returns the payment status.
 */
export async function reconcileOrder(orderId: string, amountRupees: number): Promise<"paid" | "unpaid"> {
  const { items } = await fetchOrderPayments(orderId);
  for (const p of items) {
    if (await ensureCaptured(p, Math.round(amountRupees * 100))) {
      await markBookingPaid(orderId, p.id, p.method);
      return "paid";
    }
  }
  return "unpaid";
}
