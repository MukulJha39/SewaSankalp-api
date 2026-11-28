import { env } from "../config/env";
import { redis } from "../db/redis";
import { HttpError } from "../utils/errors";
import { logger } from "../utils/logger";

/**
 * OpenStreetMap Nominatim, called from the server (never the browser) so we can
 * follow its usage policy: https://operations.osmfoundation.org/policies/nominatim/
 *  - at most 1 request per second (shared across workers via Redis when configured),
 *  - an identifying User-Agent,
 *  - cache results instead of repeating lookups,
 *  - show "© OpenStreetMap contributors" wherever results are displayed.
 */

const MIN_INTERVAL_MS = 1100;
const CACHE_MAX = 5000;
const cache = new Map<string, unknown>();

function remember<T>(key: string, value: T): T {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
  return value;
}

let lastLocal = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits for our turn under the 1 request/second limit, or gives up after ~5s. */
async function acquireSlot(): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (redis) {
      // One key across every worker and instance: whoever sets it owns this second.
      const ok = await redis.set("geo:nominatim:slot", "1", "PX", MIN_INTERVAL_MS, "NX");
      if (ok) return;
    } else {
      // Without Redis the limit is per process; fine for a single worker.
      const wait = lastLocal + MIN_INTERVAL_MS - Date.now();
      if (wait <= 0) {
        lastLocal = Date.now();
        return;
      }
    }
    await sleep(200);
  }
  throw new HttpError(503, "GEOCODER_BUSY", "Location lookup is busy, please try again in a moment");
}

async function nominatim<T>(path: string, params: Record<string, string>, language: "hi" | "en"): Promise<T> {
  await acquireSlot();
  const url = `${env.NOMINATIM_URL}${path}?${new URLSearchParams({ format: "jsonv2", ...params })}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": env.GEOCODER_USER_AGENT, "Accept-Language": language === "hi" ? "hi,en" : "en" },
      signal: AbortSignal.timeout(6000),
    });
  } catch (err) {
    logger.warn({ err }, "Geocoder request failed");
    throw new HttpError(502, "GEOCODER_UNAVAILABLE", "Couldn't look up this location right now");
  }
  if (!res.ok) {
    logger.warn({ status: res.status }, "Geocoder returned an error");
    throw new HttpError(502, "GEOCODER_UNAVAILABLE", "Couldn't look up this location right now");
  }
  return (await res.json()) as T;
}

type NominatimAddress = Partial<
  Record<
    | "neighbourhood" | "suburb" | "quarter" | "hamlet" | "village" | "town" | "city_district"
    | "city" | "county" | "state_district" | "state" | "postcode",
    string
  >
>;

export type Place = {
  /** Short, human label for a form field, e.g. "Gomti Nagar, Lucknow". */
  label: string;
  locality: string | null;
  city: string | null;
  state: string | null;
  postcode: string | null;
  lat: number;
  lng: number;
};

function toPlace(addr: NominatimAddress, lat: number, lng: number, fallback?: string): Place {
  const locality =
    addr.neighbourhood ?? addr.suburb ?? addr.quarter ?? addr.village ?? addr.hamlet ?? addr.town ?? addr.city_district ?? null;
  const city = addr.city ?? addr.town ?? addr.state_district ?? addr.county ?? null;
  const parts = [locality, city !== locality ? city : null].filter(Boolean) as string[];
  return {
    label: parts.join(", ") || fallback || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    locality,
    city,
    state: addr.state ?? null,
    postcode: addr.postcode ?? null,
    lat,
    lng,
  };
}

/** GPS -> area name. Rounded to ~100 m for caching (and so we don't send exact positions repeatedly). */
export async function reverseGeocode(lat: number, lng: number, language: "hi" | "en"): Promise<Place> {
  const rLat = Number(lat.toFixed(3));
  const rLng = Number(lng.toFixed(3));
  const key = `rev:${language}:${rLat},${rLng}`;
  const hit = cache.get(key) as Place | undefined;
  if (hit) return { ...hit, lat, lng };

  const body = await nominatim<{ address?: NominatimAddress; display_name?: string; error?: string }>(
    "/reverse",
    { lat: String(rLat), lon: String(rLng), zoom: "16", addressdetails: "1" },
    language,
  );
  if (body.error || !body.address) throw new HttpError(404, "NOT_FOUND", "No address found for this location");
  return { ...remember(key, toPlace(body.address, rLat, rLng, body.display_name)), lat, lng };
}

/** Address text -> up to 5 matching places in India (used by admins to pin providers). */
export async function searchPlaces(q: string, language: "hi" | "en"): Promise<(Place & { displayName: string })[]> {
  const key = `search:${language}:${q.toLowerCase()}`;
  const hit = cache.get(key) as (Place & { displayName: string })[] | undefined;
  if (hit) return hit;
  const rows = await nominatim<{ lat: string; lon: string; display_name: string; address?: NominatimAddress }[]>(
    "/search",
    { q, countrycodes: "in", limit: "5", addressdetails: "1" },
    language,
  );
  return remember(
    key,
    rows.map((r) => ({
      ...toPlace(r.address ?? {}, Number(r.lat), Number(r.lon), r.display_name),
      displayName: r.display_name,
    })),
  );
}
