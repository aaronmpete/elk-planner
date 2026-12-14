// GET: the signed-in account and its saved data. PUT: change account settings ({reminders: true|false}).
import { json, currentUser, sameOrigin, DATA_KEYS } from './_lib.js';

export async function onRequestGet({ request, env }) {
  const u = await currentUser(request, env);
  if (!u) return json({ user: null });
  const rows = await env.DB.prepare('SELECT key, value, updated FROM user_data WHERE user_id = ?').bind(u.id).all();
  const data = {};
  for (const r of rows.results || []) if (DATA_KEYS.includes(r.key)) data[r.key] = { value: JSON.parse(r.value), updated: r.updated };
  return json({ user: { email: u.email, name: u.name, reminders: !!u.reminders }, data });
}

export async function onRequestPut({ request, env }) {
  if (!sameOrigin(request, env)) return json({ error: 'bad origin' }, 403);
  const u = await currentUser(request, env);
  if (!u) return json({ error: 'not signed in' }, 401);
  const b = await request.json().catch(() => ({}));
  if (typeof b.reminders === 'boolean') await env.DB.prepare('UPDATE users SET reminders = ? WHERE id = ?').bind(b.reminders ? 1 : 0, u.id).run();
  return json({ ok: true });
}

// DELETE: remove the account and everything saved with it.
export async function onRequestDelete({ request, env }) {
  if (!sameOrigin(request, env)) return json({ error: 'bad origin' }, 403);
  const u = await currentUser(request, env);
  if (!u) return json({ error: 'not signed in' }, 401);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM user_data WHERE user_id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM reminders_sent WHERE user_id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id),
  ]);
  return json({ ok: true }, 200, { 'Set-Cookie': 'bgp_s=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' });
}
