import { Schema } from "mongoose";
import { z } from "zod";

/** Customers see services that have at least one active provider within this distance. */
export const NEARBY_RADIUS_KM = 5;
const EARTH_RADIUS_KM = 6378.1;

/**
 * GeoJSON Point, the shape MongoDB's 2dsphere index understands.
 * Note the order: [longitude, latitude].
 */
export const pointSchema = new Schema(
  {
    type: { type: String, enum: ["Point"], required: true, default: "Point" },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: (c: number[]) => c.length === 2 && Math.abs(c[0]!) <= 180 && Math.abs(c[1]!) <= 90,
        message: "Invalid coordinates",
      },
    },
    // Optional extras from the browser / geocoder.
    accuracyM: { type: Number },
    label: { type: String, trim: true },
    capturedAt: { type: Date },
  },
  { _id: false },
);

/** Validated lat/lng from a request (query string or body; strings are coerced). */
export const latLng = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

/** Optional location attached to a booking / application / provider. */
export const locationInput = latLng.extend({
  accuracyM: z.coerce.number().min(0).max(100_000).optional(),
  label: z.string().trim().max(160).optional(),
});
export type LocationInput = z.infer<typeof locationInput>;

export function toPoint(loc: LocationInput) {
  return {
    type: "Point" as const,
    coordinates: [loc.lng, loc.lat],
    ...(loc.accuracyM !== undefined ? { accuracyM: Math.round(loc.accuracyM) } : {}),
    ...(loc.label ? { label: loc.label } : {}),
    capturedAt: new Date(),
  };
}

/** MongoDB filter: point field within `radiusKm` of lat/lng (uses the 2dsphere index). */
export function withinRadius(lat: number, lng: number, radiusKm = NEARBY_RADIUS_KM) {
  return { $geoWithin: { $centerSphere: [[lng, lat], radiusKm / EARTH_RADIUS_KM] } };
}

/** Great-circle distance in km between two [lng, lat] pairs. */
export function distanceKm(a: number[], b: number[]): number {
  const [lng1, lat1] = a as [number, number];
  const [lng2, lat2] = b as [number, number];
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
