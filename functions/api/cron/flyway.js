// POST with header X-Cron-Secret: pull fresh Flyway Forecast weather. Called hourly by a GitHub Actions schedule.
// If a pull fails, the last good snapshot stays; the page flags weather older than 3 hours as out of date.
import { json } from '../_lib.js';
import { refresh } from '../_flyway.js';

export async function onRequestPost({ request, env }) {
  if (!env.CRON_SECRET || request.headers.get('X-Cron-Secret') !== env.CRON_SECRET) return json({ error: 'forbidden' }, 403);
  try {
    const p = await refresh(env);
    return json({ ok: true, generated: p.generated, areas: Object.keys(p.areas).length });
  } catch (e) {
    return json({ ok: false, error: String(e.message || e) }, 502);
  }
}
