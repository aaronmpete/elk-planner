// PUT {key, value}: save one synced item (shortlist, points or settings) for the signed-in account.
import { json, currentUser, sameOrigin, DATA_KEYS } from './_lib.js';

export async function onRequestPut({ request, env }) {
  if (!sameOrigin(request, env)) return json({ error: 'bad origin' }, 403);
  const u = await currentUser(request, env);
  if (!u) return json({ error: 'not signed in' }, 401);
  const b = await request.json().catch(() => null);
  if (!b || !DATA_KEYS.includes(b.key)) return json({ error: 'unknown key' }, 400);
  const value = JSON.stringify(b.value ?? null);
  if (value.length > 50000) return json({ error: 'too large' }, 413);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO user_data (user_id, key, value, updated) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated = excluded.updated')
    .bind(u.id, b.key, value, now).run();
  return json({ ok: true, updated: now });
}
