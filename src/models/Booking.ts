import { Schema, model, type InferSchemaType } from "mongoose";
import { pointSchema } from "../utils/geo";

export const TIME_SLOTS = ["morning", "afternoon", "evening"] as const;
// pending -> approved (provider assigned) -> completed, or pending/approved -> rejected
export const BOOKING_STATUSES = ["pending", "approved", "completed", "rejected"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

const localizedName = new Schema(
  { hi: { type: String, required: true }, en: { type: String, required: true } },
  { _id: false },
);

const serviceSnapshot = new Schema(
  {
    id: { type: Schema.Types.ObjectId, ref: "Service", required: true },
    slug: { type: String, required: true },
    // Snapshot of name/price at booking time, so later price edits don't rewrite history.
    name: { type: localizedName, required: true },
    price: { type: Number, required: true },
  },
  { _id: false },
);

const customer = new Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    locality: { type: String, required: true, trim: true },
    // Set when the customer shared their location; used to rank nearby providers.
    location: { type: pointSchema, required: false },
  },
  { _id: false },
);

const assignment = new Schema(
  {
    providerId: { type: Schema.Types.ObjectId, ref: "Provider", required: true },
    name: { type: String, required: true },
    phone: { type: String, required: true },
    assignedAt: { type: Date, required: true },
    assignedBy: { type: Schema.Types.ObjectId, ref: "Admin", required: true },
    assignedByName: { type: String, required: true },
  },
  { _id: false },
);

export const PAYMENT_STATUSES = ["unpaid", "paid"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Online booking fee (platform + convenience), paid through Razorpay before an admin confirms. */
const payment = new Schema(
  {
    status: { type: String, enum: PAYMENT_STATUSES, default: "unpaid" },
    platformFee: { type: Number, required: true },
    convenienceFee: { type: Number, required: true },
    amount: { type: Number, required: true }, // rupees
    currency: { type: String, default: "INR" },
    razorpayOrderId: { type: String },
    razorpayPaymentId: { type: String },
    method: { type: String }, // upi, card, netbanking, wallet...
    paidAt: { type: Date },
  },
  { _id: false },
);

const historyEntry = new Schema(
  {
    status: { type: String, enum: BOOKING_STATUSES, required: true },
    at: { type: Date, required: true },
    byName: { type: String },
    note: { type: String },
  },
  { _id: false },
);

const bookingSchema = new Schema(
  {
    // Short, human-friendly reference shown to the customer (e.g. "SS-7K3QX9").
    reference: { type: String, required: true, unique: true },
    service: { type: serviceSnapshot, required: true },
    customer: { type: customer, required: true },
    scheduledDate: { type: Date, required: true },
    timeSlot: { type: String, enum: TIME_SLOTS, required: true },
    language: { type: String, enum: ["hi", "en"], default: "hi" },
    status: { type: String, enum: BOOKING_STATUSES, default: "pending" },
    adminNote: { type: String, trim: true },
    // Set when an admin approves the request and assigns a provider.
    assignment: { type: assignment, required: false },
    rejectionReason: { type: String, trim: true },
    // Audit trail of status changes (small: at most a handful of entries).
    history: { type: [historyEntry], default: [] },
    // Absent on bookings made before online fees existed (those don't need payment).
    payment: { type: payment, required: false },
    // Client-supplied Idempotency-Key, so retries/double-clicks don't create duplicates.
    idempotencyKey: { type: String },
  },
  { timestamps: true, versionKey: false },
);

// Admin list: filter by status, newest first, cursor pagination on _id.
bookingSchema.index({ status: 1, _id: -1 });
// Look up a customer's bookings.
bookingSchema.index({ "customer.phone": 1, _id: -1 });
bookingSchema.index({ scheduledDate: 1, status: 1 });
// Webhooks and checkout look bookings up by their Razorpay order.
bookingSchema.index({ "payment.razorpayOrderId": 1 }, { sparse: true });
// Provider clash check (same provider, same day, same slot) and provider workload.
bookingSchema.index({ "assignment.providerId": 1, scheduledDate: 1, timeSlot: 1 });
bookingSchema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } },
);

export type BookingDoc = InferSchemaType<typeof bookingSchema>;
export const Booking = model("Booking", bookingSchema);
