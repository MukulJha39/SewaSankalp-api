# Sewa Sankalp API

Express 5 + MongoDB (Mongoose) + TypeScript. Serves the website (service catalog, bookings) and the admin panel.

## Quick start

```bash
cp .env.example .env        # then set JWT_SECRET and ADMIN_PASSWORD
npm install
npm run seed                # builds indexes + loads the 8 services
npm run create-admin        # creates a Super Admin from ADMIN_EMAIL / ADMIN_PASSWORD
npm run dev                 # http://localhost:4000
```

Production: `npm run build && npm start`.

In the website, set `NEXT_PUBLIC_API_URL` (see `website/.env.local`).

## Endpoints

The full API reference is in [docs/API.md](docs/API.md). A Postman collection and a local environment are in [docs/postman/](docs/postman/).

Open http://localhost:4000/ for a status page showing whether the API, MongoDB and Redis are up.

All responses look like `{ "data": ... }`, and errors look like `{ "error": { "code", "message", "details?" } }`.

### Seed data

`npm run seed` adds the services, the Super Admin, Operations Manager and Support Agent roles, and 10 sample providers in Lucknow areas. `npm run seed -- --demo` also adds 28 sample customer requests, tagged `idempotencyKey: "demo-N"`. Remove them with `db.bookings.deleteMany({ idempotencyKey: /^demo-/ })`.

## How it handles high traffic

| Concern | What the code does |
|---|---|
| Use every CPU core | `node:cluster` forks one worker per core (`WEB_CONCURRENCY`), and restarts crashed workers |
| Hot read path (catalog) | Kept in each worker's memory, serialized once per refresh, with zero DB queries per request. `Cache-Control` + ETag let browsers and CDNs absorb repeat requests. Refreshes are single-flight, and stale data is served if Mongo is unavailable |
| Writes (bookings) | One indexed insert per booking. The service is checked against the in-memory catalog, not the DB |
| DB efficiency | Connection pooling (`MONGO_POOL_SIZE`), `.lean()` reads, indexes for every query pattern, and cursor pagination (never `skip`). Stats use indexed counts |
| Duplicates | Unique `Idempotency-Key` index, which also covers two identical requests racing each other |
| Abuse | Per-IP rate limits (global, booking, lookup, login), 16 KB body cap, helmet, CORS allow-list |
| Horizontal scale | Stateless JWT auth. With `REDIS_URL` set, rate limits and cache invalidation are shared across all instances |
| Cold starts on free hosting | A `node-cron` job in the cluster primary pings `KEEP_ALIVE_URL/health/ready` every 4 minutes (`KEEP_ALIVE_CRON`), so hosts like Render never idle the API out. On Render it uses `RENDER_EXTERNAL_URL` automatically; it is off when no URL is set |
| Zero-downtime deploys | Graceful shutdown on SIGTERM. Keep-alive timeout is longer than the load balancer's, which avoids random 502s |

### Measured locally

On one 8-core Windows laptop, with the load generator, 4 workers, and MongoDB all running on the same machine and 500 concurrent connections:

| Endpoint | Throughput |
|---|---|
| `GET /services` | ~2.5k req/s |
| `POST /bookings` | ~850 req/s, 13,322 bookings saved, 0 duplicates |

A no-op route only reached ~4.6k req/s, so these numbers are limited by the laptop, not the API code. Run your own test with `RATE_LIMIT_ENABLED=false npm start` and then `npm run loadtest` (or `npm run loadtest -- bookings`).

### Production setup for ~100k concurrent users

A single server cannot hold 100k users. Plan for this setup:

1. Run **several API instances** (e.g. 3–6 × 4 vCPU) behind a load balancer, with `TRUST_PROXY=1`.
2. Use a **MongoDB replica set or Atlas cluster** (M30 or higher). Keep `MONGO_POOL_SIZE × workers × instances` under the cluster's connection limit.
3. Set **`REDIS_URL`**, so rate limits are global and admin edits reach every instance immediately.
4. Put a **CDN** (e.g. Cloudflare) in front of `GET /api/v1/services`. It is already cacheable for 30s.
5. Run `npm run seed` during deploys to sync indexes. `autoIndex` is off in production.
