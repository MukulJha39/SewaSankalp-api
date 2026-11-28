import { Schema, model, type InferSchemaType } from "mongoose";

export const SERVICE_CATEGORIES = ["home", "building", "daily"] as const;
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number];

const localized = new Schema(
  { hi: { type: String, required: true, trim: true }, en: { type: String, required: true, trim: true } },
  { _id: false },
);

const serviceSchema = new Schema(
  {
    // Stable, URL-safe identifier used by the website (e.g. "electrician").
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    icon: { type: String, required: true },
    category: { type: String, enum: SERVICE_CATEGORIES, required: true },
    name: { type: localized, required: true },
    description: { type: localized, required: true },
    price: { type: Number, required: true, min: 0 },
    rating: { type: Number, min: 0, max: 5, default: 0 },
    badge: { type: localized, required: false },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

serviceSchema.index({ isActive: 1, category: 1, sortOrder: 1 });

export type ServiceDoc = InferSchemaType<typeof serviceSchema>;
export const Service = model("Service", serviceSchema);
