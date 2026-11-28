/**
 * Quick load test against a running API.
 *   npm run loadtest                      # catalog reads
 *   npm run loadtest -- bookings          # booking writes
 * Env: API_URL (default http://localhost:4000), CONNECTIONS (default 500), DURATION (default 20)
 *
 * Note: rate limits will kick in from a single IP. For a throughput test, raise
 * the limits temporarily or run the API with NODE_ENV=test-loadtest values.
 */
import autocannon from "autocannon";

const url = process.env.API_URL ?? "http://localhost:4000";
const connections = Number(process.env.CONNECTIONS ?? 500);
const duration = Number(process.env.DURATION ?? 20);
const mode = process.argv[2] ?? "services";

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

const opts: autocannon.Options =
  mode === "bookings"
    ? {
        url: `${url}/api/v1/bookings`,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          serviceId: "electrician",
          name: "Load Test",
          phone: "9999999999",
          locality: "Test",
          date: tomorrow,
          timeSlot: "morning",
        }),
        connections,
        duration,
      }
    : { url: `${url}/api/v1/services`, connections, duration };

const instance = autocannon(opts, (err, result) => {
  if (err) throw err;
  console.log(autocannon.printResult(result));
});
autocannon.track(instance, { renderProgressBar: true });
