// GET: the latest Flyway Forecast weather snapshot for site/waterfowl/. Refreshed hourly by /api/cron/flyway.
import { json } from './_lib.js';
import { refresh } from './_flyway.js';

export async function onRequestGet({ env }) {
  const row = await env.DB.prepare('SELECT json FROM flyway_snapshots ORDER BY day DESC LIMIT 1').first();
  if (row) return new Response(row.json, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' } });
  try {
    return json(await refresh(env)); // very first visit, before the hourly pull has run
  } catch (e) {
    return json({ error: 'weather unavailable' }, 503);
  }
}
