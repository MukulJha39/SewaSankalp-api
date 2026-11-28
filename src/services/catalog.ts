import { createHash } from "node:crypto";
import { Service, type ServiceCategory } from "../models/Service";
import { redis } from "../db/redis";
import { logger } from "../utils/logger";

/**
 * The service catalog is small (tens of rows) and read on every page view, while
 * it changes only when an admin edits it. So every worker keeps it in memory and
 * serves reads with zero DB round-trips. Under 100k users this turns the hottest
 * endpoint into pure CPU work.
 *
 * - TTL refresh keeps workers eventually consistent even without Redis.
 * - With Redis, admin edits publish an invalidation so every worker on every
 *   instance drops its copy immediately.
 * - Concurrent misses share one in-flight query (no thundering herd on expiry).
 */

export type PublicService = {
  id: string;
  _id: string;
  icon: string;
  category: ServiceCategory;
  name: { hi: string; en: string };
  description: { hi: string; en: string };
  price: number;
  rating: number;
  badge?: { hi: string; en: string };
};

const TTL_MS = 30_000;
const CHANNEL = "catalog:invalidate";

type Cache = {
  data: PublicService[];
  bySlug: Map<string, PublicService>;
  /** Pre-serialized `{ data: [...] }` for the unfiltered list, plus its ETag. */
  allBody: string;
  allEtag: string;
  expiresAt: number;
};

let cache: Cache | null = null;
let inflight: Promise<Cache> | null = null;
// Bumped on every invalidation, so a refresh that started before an admin edit
// doesn't put pre-edit data back into the cache.
let generation = 0;

async function load(): Promise<Cache> {
  const startedAt = generation;
  const rows = await Service.find({ isActive: true })
    .sort({ sortOrder: 1, _id: 1 })
    .select("slug icon category name description price rating badge")
    .lean();

  const data: PublicService[] = rows.map((r) => ({
    id: r.slug,
    _id: String(r._id),
    icon: r.icon,
    category: r.category,
    name: { hi: r.name.hi, en: r.name.en },
    description: { hi: r.description.hi, en: r.description.en },
    price: r.price,
    rating: r.rating ?? 0,
    ...(r.badge?.hi && r.badge?.en ? { badge: { hi: r.badge.hi, en: r.badge.en } } : {}),
  }));

  const allBody = JSON.stringify({ data });
  const allEtag = `W/"${createHash("sha1").update(allBody).digest("base64url")}"`;
  const fresh: Cache = { data, bySlug: new Map(data.map((s) => [s.id, s])), allBody, allEtag, expiresAt: Date.now() + TTL_MS };
  if (startedAt === generation) cache = fresh;
  return fresh;
}

async function getCache(): Promise<Cache> {
  const current = cache;
  if (current && current.expiresAt > Date.now()) return current;
  // Serve stale data while one refresh runs, rather than making every request wait.
  if (current && inflight) return current;
  if (!inflight) {
    const p = load().finally(() => {
      if (inflight === p) inflight = null;
    });
    inflight = p;
  }
  try {
    return await inflight;
  } catch (err) {
    if (current) {
      logger.error({ err }, "Catalog refresh failed; serving stale data");
      return current;
    }
    throw err;
  }
}

export async function getActiveServices(): Promise<PublicService[]> {
  return (await getCache()).data;
}

/**
 * The unfiltered list is what nearly every page view asks for, so it is
 * serialized and hashed once per refresh instead of once per request.
 */
export async function getAllServicesResponse(): Promise<{ body: string; etag: string }> {
  const c = await getCache();
  return { body: c.allBody, etag: c.allEtag };
}

export async function getActiveServiceBySlug(slug: string): Promise<PublicService | undefined> {
  return (await getCache()).bySlug.get(slug);
}

function dropCache(): void {
  cache = null;
  inflight = null;
  generation++;
}

export async function invalidateCatalog(): Promise<void> {
  dropCache();
  if (redis) {
    try {
      await redis.publish(CHANNEL, String(process.pid));
    } catch (err) {
      logger.warn({ err }, "Failed to publish catalog invalidation");
    }
  }
}

/** Subscribe this worker to cross-process invalidations (no-op without Redis). */
export function subscribeCatalogInvalidation(): void {
  if (!redis) return;
  const sub = redis.duplicate();
  sub.subscribe(CHANNEL).catch((err) => logger.error({ err }, "Catalog subscribe failed"));
  sub.on("message", dropCache);
}
