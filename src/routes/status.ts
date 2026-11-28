import { Router } from "express";
import { isMongoReady } from "../db/mongo";
import { redis } from "../db/redis";
import { env } from "../config/env";

export const statusRouter = Router();

function formatUptime(totalSeconds: number): string {
  const s = Math.floor(totalSeconds);
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const sec = s % 60;
  return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`, `${sec}s`].filter(Boolean).join(" ");
}

type Check = { name: string; state: "up" | "down" | "off" };

/** Human-friendly status page at GET / — a quick way to confirm the API is live. */
statusRouter.get("/", (_req, res) => {
  const mongo = isMongoReady();
  const redisOk = redis ? redis.status === "ready" : null;
  const ok = mongo && redisOk !== false;

  const checks: Check[] = [
    { name: "API server", state: "up" },
    { name: "MongoDB", state: mongo ? "up" : "down" },
    { name: "Redis", state: redisOk === null ? "off" : redisOk ? "up" : "down" },
  ];
  const label = { up: "Operational", down: "Unavailable", off: "Not configured" } as const;

  const rows = checks
    .map((c) => `<li><span>${c.name}</span><span class="pill ${c.state}">${label[c.state]}</span></li>`)
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="30">
<title>Sewa Sankalp API · ${ok ? "Live" : "Degraded"}</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --text:#1c2430; --muted:#6b7480; --border:#e3e6ea;
          --up:#16794c; --up-bg:#e3f5ec; --down:#b42318; --down-bg:#fdecea; --off:#6b7480; --off-bg:#eef0f2; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#111418; --card:#1a1f25; --text:#e6e9ed; --muted:#9aa3ad; --border:#2a3139;
            --up:#5fd39a; --up-bg:#16301f; --down:#ff8a80; --down-bg:#3a1a18; --off:#9aa3ad; --off-bg:#262c33; }
  }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; display:grid; place-items:center; padding:16px;
         font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif; background:var(--bg); color:var(--text); }
  .card { width:100%; max-width:440px; background:var(--card); border:1px solid var(--border); border-radius:14px; padding:28px; }
  h1 { margin:0 0 4px; font-size:20px; }
  .status { display:flex; align-items:center; gap:10px; margin:16px 0 20px; font-weight:600; font-size:17px; }
  .dot { width:12px; height:12px; border-radius:50%; background:var(--${ok ? "up" : "down"});
         box-shadow:0 0 0 4px var(--${ok ? "up" : "down"}-bg); }
  ul { list-style:none; margin:0; padding:0; border-top:1px solid var(--border); }
  li { display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px solid var(--border); }
  .pill { font-size:12px; font-weight:600; padding:2px 10px; border-radius:999px; }
  .pill.up { color:var(--up); background:var(--up-bg); }
  .pill.down { color:var(--down); background:var(--down-bg); }
  .pill.off { color:var(--off); background:var(--off-bg); }
  dl { display:grid; grid-template-columns:auto 1fr; gap:4px 16px; margin:20px 0 0; color:var(--muted); font-size:13px; }
  dd { margin:0; text-align:right; color:var(--text); font-variant-numeric:tabular-nums; }
  .foot { margin-top:20px; font-size:12px; color:var(--muted); }
  a { color:inherit; }
</style>
</head>
<body>
<main class="card">
  <h1>Sewa Sankalp API</h1>
  <div class="status"><span class="dot"></span>${ok ? "All systems operational" : "Service degraded"}</div>
  <ul>${rows}</ul>
  <dl>
    <dt>Environment</dt><dd>${env.NODE_ENV}</dd>
    <dt>Uptime</dt><dd>${formatUptime(process.uptime())}</dd>
    <dt>Checked at</dt><dd>${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC</dd>
  </dl>
  <p class="foot">Auto-refreshes every 30s · JSON: <a href="/health/live">/health/live</a> · <a href="/health/ready">/health/ready</a></p>
</main>
</body>
</html>`;

  res
    .status(ok ? 200 : 503)
    .set("Cache-Control", "no-store")
    .type("html")
    .send(html);
});
