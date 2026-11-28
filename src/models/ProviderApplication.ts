import { Schema, model, type InferSchemaType } from "mongoose";
import { pointSchema } from "../utils/geo";

/**
 * submitted -> (admin) approved | pending | rejected
 * pending / rejected -> (applicant fixes and resubmits) submitted
 *
 * "pending" means "on hold: the applicant needs to fix something" and always has a remark.
 */
export const APPLICATION_STATUSES = ["submitted", "pending", "approved", "rejected"] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export const REVIEW_DECISIONS = ["approved", "pending", "rejected"] as const;

export const DOCUMENT_KINDS = ["aadhaarFront", "aadhaarBack", "selfie"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

const documentRef = new Schema(
  {
    fileId: { type: Schema.Types.ObjectId, required: true }, // GridFS file in the "providerDocs" bucket
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
    uploadedAt: { type: Date, required: true },
  },
  { _id: false },
);

const documents = new Schema(
  {
    aadhaarFront: { type: documentRef, required: true },
    aadhaarBack: { type: documentRef, required: true },
    selfie: { type: documentRef, required: true },
  },
  { _id: false },
);

/**
 * The work they want to do: a catalog service (slug + name snapshot, so later
 * catalog edits don't rewrite the application), or free text when it's not listed.
 */
const serviceChoice = new Schema(
  {
    slug: { type: String },
    name: { type: new Schema({ hi: String, en: String }, { _id: false }) },
    other: { type: String, trim: true },
  },
  { _id: false },
);

const historyEntry = new Schema(
  {
    status: { type: String, enum: APPLICATION_STATUSES, required: true },
    at: { type: Date, required: true },
    byName: { type: String }, // admin name, or absent when the applicant submitted
    remark: { type: String },
  },
  { _id: false },
);

const providerApplicationSchema = new Schema(
  {
    // One application per mobile number; resubmissions update it in place.
    phone: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    address: { type: String, required: true, trim: true },
    // Required by the API for new submissions; optional here for applications made before it existed.
    service: { type: serviceChoice },
    // Optional GPS shared by the applicant; becomes the provider's work location on approval.
    location: { type: pointSchema, required: false },
    documents: { type: documents, required: true },
    status: { type: String, enum: APPLICATION_STATUSES, default: "submitted" },
    // Latest admin remark shown to the applicant (reason for pending / rejection).
    remark: { type: String, trim: true },
    reviewedAt: { type: Date },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "Admin" },
    reviewedByName: { type: String },
    submittedAt: { type: Date, required: true },
    submissionCount: { type: Number, default: 1 },
    language: { type: String, enum: ["hi", "en"], default: "hi" },
    // Set when approved: the Provider record created/linked for this person.
    providerId: { type: Schema.Types.ObjectId, ref: "Provider" },
    history: { type: [historyEntry], default: [] },
  },
  { timestamps: true, versionKey: false },
);

// Admin list: filter by status, newest first, cursor pagination on _id.
providerApplicationSchema.index({ status: 1, _id: -1 });

export type ProviderApplicationDoc = InferSchemaType<typeof providerApplicationSchema>;
export const ProviderApplication = model("ProviderApplication", providerApplicationSchema);
