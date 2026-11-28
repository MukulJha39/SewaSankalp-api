import { Router } from "express";
import { z } from "zod";
import { geoLimiter } from "../middleware/rateLimit";
import { reverseGeocode } from "../services/geocoder";
import { latLng } from "../utils/geo";
import { parse } from "../utils/validate";

export const geoRouter = Router();

/**
 * GET /api/v1/geo/reverse?lat=26.85&lng=80.99&lang=hi
 * -> { label: "Gomti Nagar, Lucknow", locality, city, state, postcode, attribution }
 */
geoRouter.get("/reverse", geoLimiter, async (req, res) => {
  const { lat, lng, lang } = parse(latLng.extend({ lang: z.enum(["hi", "en"]).default("hi") }), req.query);
  const place = await reverseGeocode(lat, lng, lang);
  res.set("Cache-Control", "private, max-age=3600");
  res.json({ data: { ...place, attribution: "© OpenStreetMap contributors" } });
});
