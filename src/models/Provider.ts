import { Schema, model } from "mongoose";
import { pointSchema } from "../utils/geo";

/** A local professional (electrician, cook, ...) who can be assigned to customer requests. */
const providerSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, unique: true, trim: true },
    // Service slugs this person can do, e.g. ["electrician", "plumber"].
    services: { type: [String], required: true, default: [] },
    // Areas they cover, stored lower-case for matching against a request's locality.
    localities: { type: [String], default: [] },
    // Where they work from: the centre of the 5 km radius used to match nearby customers.
    location: { type: pointSchema, required: false },
    experienceYears: { type: Number, min: 0, max: 60, default: 0 },
    rating: { type: Number, min: 0, max: 5, default: 0 },
    notes: { type: String, trim: true, default: "" },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, versionKey: false },
);

// Suggest providers for a service.
providerSchema.index({ services: 1, isActive: 1 });
// "Which services have a provider within 5 km of this customer?"
providerSchema.index({ location: "2dsphere" });

export const Provider = model("Provider", providerSchema);
