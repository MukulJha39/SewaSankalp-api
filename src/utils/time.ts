const IST_OFFSET_MS = 5.5 * 3600_000;

/** Today's calendar date in India, as "YYYY-MM-DD". */
export function todayInIndia(): string {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Start of today as stored in `scheduledDate` (bookings store the calendar day
 * at UTC midnight, e.g. "2026-11-29" -> 2026-11-29T00:00:00Z).
 */
export function indiaDayStart(): Date {
  return new Date(`${todayInIndia()}T00:00:00.000Z`);
}

/** The real instant midnight-in-India happened today (for createdAt / _id comparisons). */
export function indiaMidnightInstant(): Date {
  return new Date(indiaDayStart().getTime() - IST_OFFSET_MS);
}
