import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env";
import { HttpError } from "../utils/errors";
import { logger } from "../utils/logger";

/**
 * Minimal Razorpay client over its REST API (no SDK needed).
 * Docs: https://razorpay.com/docs/api/orders/ and
 *       https://razorpay.com/docs/payments/server-integration/nodejs/payment-gateway/build-integration/
 */

const BASE = "https://api.razorpay.com/v1";

export function paymentsEnabled(): boolean {
  return !!(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET);
}

/** The booking fee breakdown in rupees. */
export function bookingFees() {
  return {
    platformFee: env.PLATFORM_FEE,
    convenienceFee: env.CONVENIENCE_FEE,
    amount: env.PLATFORM_FEE + env.CONVENIENCE_FEE,
    currency: "INR" as const,
  };
}

function requireKeys(): { keyId: string; secret: string } {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", "Online payment isn't set up yet. Please try again later.");
  }
  return { keyId: env.RAZORPAY_KEY_ID, secret: env.RAZORPAY_KEY_SECRET };
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const { keyId, secret } = requireKeys();
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString("base64")}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    logger.error({ err, path }, "Razorpay request failed");
    throw new HttpError(502, "PAYMENT_GATEWAY_ERROR", "Couldn't reach the payment gateway. Please try again.");
  }
  const json = (await res.json().catch(() => null)) as (T & { error?: { description?: string } }) | null;
  if (!res.ok || !json) {
    // Never log the key; Razorpay's error description is safe to log.
    logger.error({ status: res.status, path, error: json?.error?.description }, "Razorpay returned an error");
    if (res.status === 401) {
      throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", "Payment gateway keys are invalid. Please contact support.");
    }
    throw new HttpError(502, "PAYMENT_GATEWAY_ERROR", "The payment gateway returned an error. Please try again.");
  }
  return json;
}

export type RazorpayOrder = { id: string; amount: number; currency: string; status: "created" | "attempted" | "paid" };
export type RazorpayPayment = {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: "created" | "authorized" | "captured" | "refunded" | "failed";
  method?: string;
};

/** Amount in rupees; Razorpay wants paise. */
export function createOrder(amountRupees: number, receipt: string, notes: Record<string, string>) {
  return call<RazorpayOrder>("POST", "/orders", {
    amount: Math.round(amountRupees * 100),
    currency: "INR",
    receipt: receipt.slice(0, 40),
    notes,
  });
}

export function fetchPayment(paymentId: string) {
  return call<RazorpayPayment>("GET", `/payments/${encodeURIComponent(paymentId)}`);
}

export function fetchOrderPayments(orderId: string) {
  return call<{ items: RazorpayPayment[] }>("GET", `/orders/${encodeURIComponent(orderId)}/payments`);
}

/**
 * Accounts without auto-capture leave payments "authorized" (and auto-refund them after a
 * few days). Capturing here makes the flow work whatever the dashboard setting is.
 */
export function capturePayment(paymentId: string, amountPaise: number) {
  return call<RazorpayPayment>("POST", `/payments/${encodeURIComponent(paymentId)}/capture`, {
    amount: amountPaise,
    currency: "INR",
  });
}

function safeEqualHex(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Checkout success handler: signature = HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
export function verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean {
  const { secret } = requireKeys();
  const expected = createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  return safeEqualHex(expected, signature);
}

/** Webhooks: X-Razorpay-Signature = HMAC_SHA256(raw request body, webhook secret). */
export function verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
  if (!env.RAZORPAY_WEBHOOK_SECRET) return false;
  const expected = createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET).update(rawBody).digest("hex");
  return safeEqualHex(expected, signature);
}
