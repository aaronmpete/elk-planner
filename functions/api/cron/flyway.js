// POST with header X-Cron-Secret: pull fresh Flyway Forecast data. Called by a GitHub Actions schedule.
// ?parts=weather,water,alerts (default) or ?parts=birds. Each part succeeds or fails on its own; the last good
// data stays in place when a feed is down, and the page flags weather older than 3 hours.
import { json } from '../_lib.js';
import { refresh } from '../_flyway.js';

export async function onRequestPost({ request, env }) {
  if (!env.CRON_SECRET || request.headers.get('X-Cron-Secret') !== env.CRON_SECRET) return json({ error: 'forbidden' }, 403);
  const parts = (new URL(request.url).searchParams.get('parts') || 'weather,water,alerts').split(',').map((s) => s.trim()).filter(Boolean);
  const out = await refresh(env, parts);
  const failed = Object.values(out).some((x) => x && x.error);
  return json({ ok: !failed, ...out }, failed ? 207 : 200);
}
