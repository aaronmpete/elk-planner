// GET: everything the waterfowl page needs. The latest weather snapshot (three forecast models) plus the newest
// stream gauge, NWS alert and eBird readings for each area. Refreshed by /api/cron/flyway.
import { json } from './_lib.js';
import { refresh } from './_flyway.js';

export async function onRequestGet({ env }) {
  let row = await env.DB.prepare('SELECT json FROM flyway_snapshots ORDER BY day DESC LIMIT 1').first();
  if (!row) {
    await refresh(env, ['weather']); // very first visit, before the hourly pull has run
    row = await env.DB.prepare('SELECT json FROM flyway_snapshots ORDER BY day DESC LIMIT 1').first();
    if (!row) return json({ error: 'weather unavailable' }, 503);
  }
  const data = JSON.parse(row.json);
  const feeds = (await env.DB.prepare('SELECT feed, json, updated FROM flyway_feeds').all()).results || [];
  data.feeds = {};
  for (const f of feeds) { try { data.feeds[f.feed] = { updated: f.updated, areas: JSON.parse(f.json) }; } catch (e) { /* skip */ } }
  return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' } });
}
