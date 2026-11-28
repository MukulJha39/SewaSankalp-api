import { Router } from "express";
import { z } from "zod";
import { requirePermission } from "../../middleware/auth";
import { searchPlaces } from "../../services/geocoder";
import { parse } from "../../utils/validate";

export const geoAdminRouter = Router();

/** GET /api/v1/admin/geo/search?q=Gomti+Nagar+Lucknow -> up to 5 places in India */
geoAdminRouter.get("/search", requirePermission("providers.manage", "applications.review"), async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(3).max(160) }), req.query);
  res.json({ data: await searchPlaces(q, "en"), attribution: "© OpenStreetMap contributors" });
});
