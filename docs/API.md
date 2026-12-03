# Sewa Sankalp API reference

Base URL: `http://localhost:4000` locally. All API routes are under `/api/v1`.

A Postman collection with every endpoint is in [`docs/postman/`](postman/). See [Using the Postman collection](#using-the-postman-collection).

## Contents

- [Conventions](#conventions)
- [Authentication](#authentication)
- [Rate limits](#rate-limits)
- [Health and status](#health-and-status)
- [Services](#services)
- [Geo](#geo)
- [Phone verification](#phone-verification)
- [Bookings](#bookings)
- [Provider applications](#provider-applications)
- [Payments webhook](#payments-webhook)
- [Admin](#admin)
- [Error codes](#error-codes)
- [Using the Postman collection](#using-the-postman-collection)

---

## Conventions

**Responses.** A successful response wraps its payload in `data`:

```json
{ "data": { ... } }
```

List endpoints that page through results also return `page`:

```json
{ "data": [ ... ], "page": { "limit": 25, "hasMore": true, "nextCursor": "6750a1f2c3d4e5f601234567" } }
```

To get the next page, send `cursor=<nextCursor>`. Paging is by cursor, not offset.

**Errors.** Every error has the same shape:

```json
{ "error": { "code": "BAD_REQUEST", "message": "Validation failed", "details": [ { "path": "phone", "message": "Enter a valid mobile number" } ] } }
```

`details` is present on validation errors (a list of `{ path, message }`) and on some conflicts. See [Error codes](#error-codes).

**Request bodies** are JSON (`Content-Type: application/json`), capped at 16 KB. The one exception is the provider application, which is `multipart/form-data`.

**Phone numbers** are accepted with spaces, dashes and an optional `+` (e.g. `98765 43210`, `+91-98765-43210`). They are stored as 10–15 digits with an optional leading `+`.

**Languages.** Localized text is an object `{ "hi": "...", "en": "..." }`. `language` / `lang` fields take `hi` or `en`. The default is `hi`.

**Dates** are `YYYY-MM-DD`, interpreted in India time (IST). Timestamps in responses are ISO 8601 UTC.

**Locations** are sent as:

```json
{ "lat": 26.85, "lng": 80.99, "accuracyM": 25, "label": "Gomti Nagar, Lucknow" }
```

`accuracyM` and `label` are optional. Stored documents return GeoJSON: `{ "type": "Point", "coordinates": [lng, lat], ... }`.

**Request IDs.** Send `X-Request-Id` to trace a request through the logs. Otherwise the server generates one. It is echoed back in the `X-Request-Id` response header.

---

## Authentication

There are two kinds of bearer token, both sent as `Authorization: Bearer <token>`. Neither is accepted in place of the other.

| Token | How to get it | Lifetime | Used for |
|---|---|---|---|
| **Admin token** | `POST /api/v1/admin/auth/login` | `JWT_EXPIRES_IN` (default 12h) | Everything under `/api/v1/admin` |
| **Phone session token** | `POST /api/v1/phone/verify` | 30 minutes | Provider applications |

Customer bookings don't use a token. Instead, the phone number must have been verified by OTP, and booking lookups need the reference **and** the phone number used to book.

**Admin permissions.** Every admin route checks a permission held by the member's role. Permissions are reloaded on every request, so role changes and deactivations take effect immediately. The built-in **Super Admin** role has every permission.

| Permission | Allows |
|---|---|
| `dashboard.view` | Dashboard stats |
| `bookings.view` | View booking requests and customer details |
| `bookings.approve` | Approve, reject, assign providers, complete, edit notes |
| `providers.view` / `providers.manage` | View / add, edit, deactivate providers |
| `applications.view` / `applications.review` | View / decide provider applications (includes Aadhaar photos) |
| `services.view` / `services.manage` | View / edit the service catalog |
| `members.view` / `members.manage` | View / add and change admin members |
| `roles.view` / `roles.manage` | View / create, edit, delete roles |

---

## Rate limits

Limits are per client IP. When `REDIS_URL` is set they are shared across all instances. Exceeding one returns `429 RATE_LIMITED`. Responses carry the standard `RateLimit` and `RateLimit-Policy` headers.

| Applies to | Limit |
|---|---|
| Every `/api/v1` route | 600 / minute |
| `POST /bookings` | 30 / 10 min |
| Booking lookups and payment routes, `GET /provider-applications/me` | 60 / 10 min |
| `POST /phone/status` | 60 / 10 min |
| `POST /phone/otp` | 10 / 10 min (plus a per-number resend cooldown) |
| `POST /phone/verify` | 30 / 10 min |
| `POST /provider-applications` | 10 / hour |
| `GET /geo/reverse` | 30 / 10 min |
| `POST /admin/auth/login` | 10 failed attempts / 15 min |

`/`, `/health/*` and the payments webhook are not rate limited.

---

## Health and status

### `GET /`

An HTML status page showing the API, MongoDB and Redis. It refreshes every 30 seconds. Returns **200** when everything is reachable and **503** otherwise, so you can point an uptime monitor at it.

### `GET /health/live`

Liveness: the process is running. Use for restart probes.

```json
{ "status": "ok" }
```

### `GET /health/ready`

Readiness: MongoDB (and Redis, if configured) are reachable. Use for load balancer health checks. Returns **200** or **503**.

```json
{ "status": "ok", "mongo": true, "redis": null }
```

`redis` is `null` when Redis isn't configured.

---

## Services

The service catalog is cached in memory. Responses are cacheable for 30 seconds (`Cache-Control: public, max-age=30, stale-while-revalidate=120`).

### `GET /api/v1/services`

Lists active services.

| Query | Values |
|---|---|
| `category` | `all`, `home`, `building`, `daily` |
| `q` | Search text (max 100), matched against name and description |
| `lang` | `hi` or `en`: which language `q` searches. Both if omitted |

With no filters, the response carries an `ETag`. Send it back in `If-None-Match` to get a `304`.

```json
{
  "data": [
    {
      "_id": "6750a1f2c3d4e5f601234567",
      "id": "electrician",
      "icon": "⚡",
      "category": "home",
      "name": { "hi": "इलेक्ट्रीशियन", "en": "Electrician" },
      "description": { "hi": "...", "en": "..." },
      "price": 299,
      "rating": 4.7,
      "badge": { "hi": "लोकप्रिय", "en": "Popular" }
    }
  ]
}
```

`id` is the slug, used as `serviceId` when booking. `badge` is omitted when a service has none.

### `GET /api/v1/services/:slug`

One active service, e.g. `/api/v1/services/electrician`. Returns `404 NOT_FOUND` if it doesn't exist or is inactive.

### `GET /api/v1/services/nearby?lat=&lng=`

Slugs of services that have at least one active provider within 5 km of the point.

```json
{ "data": { "radiusKm": 5, "available": ["electrician", "plumber"] } }
```

---

## Geo

### `GET /api/v1/geo/reverse?lat=&lng=&lang=`

Turns GPS coordinates into an area name, using OpenStreetMap Nominatim. `lang` is `hi` (default) or `en`. Results are cached.

```json
{
  "data": {
    "label": "Gomti Nagar, Lucknow",
    "locality": "Gomti Nagar",
    "city": "Lucknow",
    "state": "Uttar Pradesh",
    "postcode": "226010",
    "lat": 26.85,
    "lng": 80.99,
    "attribution": "© OpenStreetMap contributors"
  }
}
```

---

## Phone verification

A phone number must be verified by OTP before it can create a booking. Once verified, it stays verified.

### `POST /api/v1/phone/status`

```json
{ "phone": "9876543210" }
```
→ `{ "data": { "verified": false } }`

### `POST /api/v1/phone/otp`

Sends a 6-digit code by SMS.

| Field | Notes |
|---|---|
| `phone` | Required |
| `purpose` | `booking` (default): skips sending if the number is already verified. `session`: always sends. Use this when you need a fresh phone session token, e.g. for provider applications |

```json
{ "data": { "expiresIn": 300, "resendIn": 30, "devCode": "123456" } }
```

`devCode` is only included outside production. If the number is already verified and `purpose` is `booking`: `{ "data": { "alreadyVerified": true } }`.

Requesting again too soon returns `429 OTP_COOLDOWN` with `details.resendIn` (seconds).

### `POST /api/v1/phone/verify`

```json
{ "phone": "9876543210", "code": "123456" }
```
→ `{ "data": { "verified": true, "token": "<phone session token>" } }`

Marks the number verified and returns a 30-minute phone session token. A wrong code returns `400`. Codes expire after 5 minutes and lock after 5 wrong attempts.

---

## Bookings

**Lifecycle:** `pending` → `approved` (a provider is assigned) → `completed`. A `pending` or `approved` booking can also become `rejected`. The online booking fee must be paid before an admin can approve.

The public booking object never includes the customer's phone number:

```json
{
  "reference": "SS-7K3QX9AB",
  "status": "pending",
  "payment": { "status": "unpaid", "amount": 50, "platformFee": 25, "convenienceFee": 25, "paidAt": null },
  "service": { "id": "electrician", "name": { "hi": "...", "en": "Electrician" }, "price": 299 },
  "date": "2026-12-15",
  "timeSlot": "morning",
  "createdAt": "2026-12-02T09:30:00.000Z"
}
```

### `GET /api/v1/bookings/fees`

What the customer pays online per booking.

```json
{ "data": { "amount": 50, "platformFee": 25, "convenienceFee": 25, "paymentsEnabled": true } }
```

### `POST /api/v1/bookings`

Creates a booking. The phone number must be verified first.

Header: `Idempotency-Key: <8–100 chars>`. Optional, but recommended. Generate one per form submission. Retrying with the same key returns the original booking (`200`) instead of creating a duplicate.

| Field | Rules |
|---|---|
| `serviceId` | Active service slug, e.g. `electrician` |
| `name` | 2–80 chars |
| `phone` | Verified phone number |
| `locality` | 2–120 chars |
| `date` | `YYYY-MM-DD`, from today (IST) up to 90 days ahead |
| `timeSlot` | `morning`, `afternoon`, `evening` |
| `language` | `hi` (default) or `en` |
| `location` | Optional [location](#conventions) |

```json
{
  "serviceId": "electrician",
  "name": "Ramesh Kumar",
  "phone": "9876543210",
  "locality": "Gomti Nagar, Lucknow",
  "date": "2026-12-15",
  "timeSlot": "morning",
  "language": "hi",
  "location": { "lat": 26.85, "lng": 80.99 }
}
```

Returns **201** with the booking and a `Location` header. Errors: `400` (validation, past or too-far date, service not available), `403 PHONE_NOT_VERIFIED`.

### `GET /api/v1/bookings/:reference?phone=`

The customer checks their booking. The phone must match the one used to book, otherwise `404`.

### `POST /api/v1/bookings/:reference/payment/order`

```json
{ "phone": "9876543210" }
```

Creates the Razorpay order for the booking fee, or reuses the existing one. Returns what Razorpay Checkout needs:

```json
{
  "data": {
    "keyId": "rzp_test_xxx",
    "orderId": "order_XXXXXXXX",
    "amount": 5000,
    "currency": "INR",
    "platformFee": 25,
    "convenienceFee": 25,
    "prefill": { "name": "Ramesh Kumar", "contact": "9876543210" }
  }
}
```

`amount` is in paise. Errors: `409 ALREADY_PAID`, `409 NO_PAYMENT_DUE`, `409 NOT_PAYABLE` (booking rejected or completed).

### `POST /api/v1/bookings/:reference/payment/verify`

Send the values Razorpay Checkout returns on success:

```json
{
  "phone": "9876543210",
  "razorpayOrderId": "order_XXXXXXXX",
  "razorpayPaymentId": "pay_XXXXXXXX",
  "razorpaySignature": "..."
}
```

The signature is verified, then the booking is marked paid. Returns the updated booking. Errors: `400` if the order belongs to a different booking, `400 INVALID_SIGNATURE`.

---

## Provider applications

People apply to become service providers. Requires a **phone session token**: request an OTP with `purpose: "session"`, then verify it.

**Statuses:** `submitted` (awaiting review) → `approved`, `pending` (changes requested) or `rejected`. In `pending` or `rejected` the applicant can edit and resubmit.

### `GET /api/v1/provider-applications/me`

The caller's application, or `data: null`.

```json
{
  "data": {
    "status": "pending",
    "remark": "Aadhaar photo is blurry, please upload again",
    "name": "Suresh Yadav",
    "address": "12, Sector B, Aliganj, Lucknow",
    "hasLocation": true,
    "service": { "id": "plumber", "name": { "hi": "...", "en": "Plumber" }, "other": null },
    "submittedAt": "...",
    "reviewedAt": "...",
    "submissionCount": 1,
    "canResubmit": true
  }
}
```

### `POST /api/v1/provider-applications` (multipart/form-data)

| Field | Notes |
|---|---|
| `name` | 2–80 chars |
| `address` | 10–300 chars |
| `serviceId` | Service slug, or `other` |
| `serviceOther` | Required (≥2 chars) when `serviceId` is `other` |
| `language` | `hi` (default) or `en` |
| `lat`, `lng`, `accuracyM`, `locationLabel` | Optional. `lat` and `lng` must be sent together |
| `aadhaarFront`, `aadhaarBack`, `selfie` | Image files, max 6 MB each |

The first submission needs all three photos. A resubmission keeps any photo that isn't uploaded again. Returns **201** on first submit, **200** on resubmit.

Errors: `400` (missing photos, file too large), `409 APPLICATION_LOCKED` (under review or already approved).

---

## Payments webhook

### `POST /api/v1/payments/razorpay/webhook`

Called by Razorpay for `payment.captured`, `payment.authorized` and `order.paid`. It marks bookings paid even if the customer closed the page before checkout finished.

The `X-Razorpay-Signature` header must be the HMAC-SHA256 of the raw body using `RAZORPAY_WEBHOOK_SECRET`. Otherwise it returns `400 INVALID_SIGNATURE`. A `500` makes Razorpay retry. Configure it in the Razorpay Dashboard under Webhooks.

---

## Admin

All routes below need `Authorization: Bearer <admin token>`, except login. The required permission is listed for each. When several are listed, any one of them is enough.

### Auth

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/api/v1/admin/auth/login` | — | `{ email, password }` → `{ token, me }` |
| GET | `/api/v1/admin/me` | signed in | Current member, role and effective permissions |
| POST | `/api/v1/admin/me/password` | signed in | `{ currentPassword, newPassword }` (min 10 chars) |
| GET | `/api/v1/admin/permissions` | signed in | The permission catalog, grouped, for the role editor |

`me` looks like:

```json
{ "id": "...", "name": "Admin", "email": "admin@example.com", "roleId": "...", "roleName": "Super Admin", "isSuperAdmin": true, "permissions": ["dashboard.view", "..."] }
```

### Dashboard

`GET /api/v1/admin/stats` (`dashboard.view`) returns:

```json
{
  "data": {
    "bookings": { "total": 120, "today": 8, "byStatus": { "pending": 10, "approved": 30, "completed": 75, "rejected": 5 } },
    "requestsByService30d": [ { "slug": "electrician", "name": "Electrician", "count": 40 } ],
    "activeProviders": 10,
    "activeServices": 8,
    "recentPending": [ ... ]
  }
}
```

`recentPending` is empty unless the member also has `bookings.view`.

### Bookings

| Method | Path | Permission | Body / query |
|---|---|---|---|
| GET | `/api/v1/admin/bookings` | `bookings.view` | `?status=&service=&providerId=&payment=paid\|unpaid&q=&cursor=&limit=` (paged). `q` is an exact reference (`SS-…`) or phone number |
| GET | `/api/v1/admin/bookings/:id` | `bookings.view` | Full booking including `history` |
| GET | `/api/v1/admin/bookings/:id/suggestions` | `bookings.approve` | Providers for this service, ranked (see below) |
| POST | `/api/v1/admin/bookings/:id/approve` | `bookings.approve` | `{ providerId, note?, force? }`. Also used to reassign |
| POST | `/api/v1/admin/bookings/:id/reject` | `bookings.approve` | `{ reason }` (3–500 chars) |
| POST | `/api/v1/admin/bookings/:id/complete` | `bookings.approve` | `{ note? }`. Only from `approved` |
| PATCH | `/api/v1/admin/bookings/:id` | `bookings.approve` | `{ adminNote }` |
| POST | `/api/v1/admin/bookings/:id/payment/check` | `bookings.view` | Asks Razorpay whether the fee was paid and updates the booking |

**Suggestions** are ranked by: free in that date and slot → within 5 km (or locality text match when there's no GPS) → nearest → fewest upcoming jobs → highest rating. Each provider gets `distanceKm`, `localityMatch`, `busy`, `upcomingJobs` and `isCurrent` fields.

**Approve rules:**
- `409 PAYMENT_PENDING`: the booking fee isn't paid yet.
- `400`: the provider is inactive or doesn't offer this service.
- `409 PROVIDER_BUSY`: the provider already has an approved job in the same date and slot. Send `force: true` to assign anyway.
- `409 INVALID_STATE`: the booking's status doesn't allow this change, e.g. completing a pending booking.

Every status change is appended to the booking's `history`.

### Providers

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/admin/providers` | `providers.view`, `bookings.approve` | `?service=&q=&status=active\|inactive\|all`. `q` searches name, phone, localities. Max 500 |
| POST | `/api/v1/admin/providers` | `providers.manage` | Body below |
| PATCH | `/api/v1/admin/providers/:id` | `providers.manage` | Any subset of fields. `location: null` removes it |

```json
{
  "name": "Ram Prasad",
  "phone": "9123456780",
  "services": ["electrician"],
  "localities": ["gomti nagar"],
  "experienceYears": 5,
  "rating": 4.5,
  "notes": "",
  "isActive": true,
  "location": { "lat": 26.85, "lng": 80.99 }
}
```

`services` must be existing slugs (1–20). `409` if the phone number already belongs to a provider.

### Provider applications

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/admin/provider-applications` | `applications.view` | `?status=&q=&cursor=&limit=` (paged). `q` is an exact phone or part of a name |
| GET | `/api/v1/admin/provider-applications/counts` | `applications.view` | `{ submitted, pending, approved, rejected }` |
| GET | `/api/v1/admin/provider-applications/:id` | `applications.view` | Full application |
| GET | `/api/v1/admin/provider-applications/:id/documents/:kind` | `applications.view` | Image bytes. `kind` is `aadhaarFront`, `aadhaarBack` or `selfie`. Never cached |
| POST | `/api/v1/admin/provider-applications/:id/review` | `applications.review` | `{ decision, remark? }` |

`decision` is `approved`, `pending` (ask for changes) or `rejected`. `remark` (5–500 chars) is required unless approving, and is shown to the applicant. Approving creates a provider from the application, or links an existing provider with the same phone. Only `submitted` or `pending` applications can be reviewed (otherwise `409 NOT_REVIEWABLE`).

### Services

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/admin/services` | `services.view`, `providers.view`, `bookings.view` | Includes inactive services |
| POST | `/api/v1/admin/services` | `services.manage` | Body below. `409` if the slug exists |
| PATCH | `/api/v1/admin/services/:id` | `services.manage` | Any subset. `badge: null` removes the badge |

```json
{
  "slug": "painter",
  "icon": "🎨",
  "category": "building",
  "name": { "hi": "पेंटर", "en": "Painter" },
  "description": { "hi": "...", "en": "Wall painting and touch-ups" },
  "price": 499,
  "rating": 0,
  "badge": { "hi": "नया", "en": "New" },
  "isActive": true,
  "sortOrder": 10
}
```

`slug` is 2–40 lowercase letters, numbers or dashes. `category` is `home`, `building` or `daily`. `price` is whole rupees. Changes reach the public catalog immediately.

### Roles

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/admin/roles` | `roles.view`, `members.manage` | Each role includes `memberCount` |
| POST | `/api/v1/admin/roles` | `roles.manage` | `{ name, description?, permissions: [...] }` |
| PATCH | `/api/v1/admin/roles/:id` | `roles.manage` | Any subset |
| DELETE | `/api/v1/admin/roles/:id` | `roles.manage` | Only when no member has the role (otherwise `409`) |

### Members

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/api/v1/admin/members` | `members.view`, `members.manage` | |
| POST | `/api/v1/admin/members` | `members.manage` | `{ name, email, password, roleId }`. `409` if the email exists |
| PATCH | `/api/v1/admin/members/:id` | `members.manage` | `{ name?, roleId?, isActive?, password? }`. `password` resets theirs |

### Access rules

These return `403 FORBIDDEN` (or `409` where noted):

- You can only grant permissions you hold yourself, both when creating or editing roles and when assigning a role to a member.
- Only a Super Admin can assign the Super Admin role or change another Super Admin.
- You can't change your own role or deactivate yourself.
- The last active Super Admin can't be demoted or deactivated.
- Built-in roles can't be edited or deleted.

### Geo

`GET /api/v1/admin/geo/search?q=` (`providers.manage` or `applications.review`): up to 5 places in India matching `q` (3–160 chars). Used to set a provider's work location.

---

## Error codes

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `BAD_REQUEST` | Validation failed (see `details`) or the request isn't allowed |
| 400 | `BAD_JSON` | The body isn't valid JSON |
| 400 | `INVALID_SIGNATURE` | Razorpay signature didn't verify |
| 401 | `UNAUTHORIZED` | Missing, invalid or expired token, or wrong login |
| 403 | `FORBIDDEN` | Signed in, but not allowed |
| 403 | `PHONE_NOT_VERIFIED` | Verify the phone by OTP before booking |
| 404 | `NOT_FOUND` | No such resource or route |
| 409 | `CONFLICT` | Duplicate value, or someone else changed it first |
| 409 | `INVALID_STATE` | The booking's status doesn't allow this change |
| 409 | `PROVIDER_BUSY` | Provider already booked in that slot (`force: true` overrides) |
| 409 | `PAYMENT_PENDING` | Booking fee not paid yet |
| 409 | `ALREADY_PAID`, `NO_PAYMENT_DUE`, `NOT_PAYABLE` | Payment can't be started for this booking |
| 409 | `APPLICATION_LOCKED`, `APPLICATION_EXISTS`, `NOT_REVIEWABLE` | Provider application state conflicts |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 16 KB |
| 429 | `RATE_LIMITED` | Too many requests |
| 429 | `OTP_COOLDOWN` | Wait `details.resendIn` seconds before requesting another code |
| 500 | `INTERNAL` | Unexpected server error |

---

## Using the Postman collection

Files in [`docs/postman/`](postman/):

- `SewaSankalp.postman_collection.json`: every endpoint, grouped like this document, with example bodies.
- `SewaSankalp.local.postman_environment.json`: an environment for `http://localhost:4000`.

**Import:** in Postman, choose **Import** and drop in both files, then select the **Sewa Sankalp — Local** environment. Set `adminPassword` in the environment. For a deployed API, duplicate the environment and change `baseUrl`.

**Variables are filled in for you.** Test scripts save values from responses, so requests can be run in order without copying IDs around:

| Request | Saves |
|---|---|
| Admin › Auth › Login | `adminToken` (used by every Admin request) |
| Phone › Send OTP | `otpCode` (from `devCode`, non-production only) |
| Phone › Verify OTP | `phoneToken` (used by Provider applications) |
| Bookings › Create booking | `bookingReference` |
| Admin list requests (bookings, providers, applications, services) | The first item's id: `bookingId`, `providerId`, `applicationId`, `serviceId` |
| Admin create requests (provider, service, role, member) | The new id |

Every request gets a fresh `Idempotency-Key`. To test retry behaviour, replace `{{idempotencyKey}}` with a fixed value and send **Create booking** twice.

**Typical walkthroughs:**

1. *Customer booking:* Send OTP → Verify OTP → Create booking → Get booking status → Create payment order.
2. *Admin assignment:* Login → List bookings (filter `status=pending`) → Provider suggestions → Approve / assign.
3. *Provider onboarding:* Send OTP with `purpose: "session"` → Verify OTP → Submit application (attach three images) → Admin › List applications → Review application.
