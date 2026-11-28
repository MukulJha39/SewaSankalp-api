import { Router } from "express";
import { z } from "zod";
import { SERVICE_CATEGORIES } from "../models/Service";
import { getActiveServiceBySlug, getActiveServices, getAllServicesResponse } from "../services/catalog";
import { Provider } from "../models/Provider";
import { NEARBY_RADIUS_KM, latLng, withinRadius } from "../utils/geo";
import { notFound } from "../utils/errors";
import { parse } from "../utils/validate";

export const servicesRouter = Router();

/**
 * GET /api/v1/services/nearby?lat=26.85&lng=80.99
 * -> { radiusKm: 5, available: ["electrician", ...] }: services with at least one
 * active provider whose work location is within the radius.
 */
servicesRouter.get("/nearby", async (req, res) => {
  const { lat, lng } = parse(latLng, req.query);
  const available: string[] = await Provider.distinct("services", {
    isActive: true,
    location: withinRadius(lat, lng),
  });
  // Per-user position: never cache in shared caches. A minute in the browser is fine.
  res.set("Cache-Control", "private, max-age=60");
  res.json({ data: { radiusKm: NEARBY_RADIUS_KM, available } });
});

// Cache-Control lets browsers and any CDN in front of the API absorb most catalog traffic.

const listQuery = z.object({
  category: z.enum(["all", ...SERVICE_CATEGORIES]).optional(),
  q: z.string().trim().max(100).optional(),
  lang: z.enum(["hi", "en"]).optional(),
});

/** GET /api/v1/services?category=home&q=plumb&lang=en */
servicesRouter.get("/", async (req, res) => {
  const { category, q, lang } = parse(listQuery, req.query);
  res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=120");

  // Fast path: no filters -> send the pre-serialized body.
  if ((!category || category === "all") && !q) {
    const { body, etag } = await getAllServicesResponse();
    res.set("ETag", etag);
    if (req.fresh) {
      res.status(304).end();
      return;
    }
    res.type("application/json").send(body);
    return;
  }

  let items = await getActiveServices();

  if (category && category !== "all") items = items.filter((s) => s.category === category);

  const term = q?.toLocaleLowerCase();
  if (term) {
    const langs = lang ? [lang] : (["hi", "en"] as const);
    items = items.filter((s) =>
      langs.some(
        (l) =>
          s.name[l].toLocaleLowerCase().includes(term) ||
          s.description[l].toLocaleLowerCase().includes(term),
      ),
    );
  }

  res.json({ data: items });
});

/** GET /api/v1/services/:slug */
servicesRouter.get("/:slug", async (req, res) => {
  const service = await getActiveServiceBySlug(parse(z.string().max(64), req.params.slug).toLowerCase());
  if (!service) throw notFound("Service");
  res.set("Cache-Control", "public, max-age=30, stale-while-revalidate=120");
  res.json({ data: service });
});
