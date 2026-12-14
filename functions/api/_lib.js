// Shared helpers for the account API (Cloudflare Pages Functions + D1).
export const SESSION_COOKIE = 'bgp_s';
export const SESSION_DAYS = 180;
export const DATA_KEYS = ['shortlist', 'points', 'settings'];   // what an account syncs
const enc = new TextEncoder();

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export function token(bytes = 32) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function cookies(request) {
  const out = {};
  for (const part of (request.headers.get('Cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
export const cookie = (name, value, maxAge) =>
  `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// Only same-site paths are allowed as a place to return to after signing in.
export const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') && !n.includes('\\') && n.length < 500) ? n : '/account/';

// State-changing calls must come from the site itself (a JSON body from our own origin).
export function sameOrigin(request, env) {
  const o = request.headers.get('Origin');
  const site = new URL(env.SITE_URL || request.url).origin;
  return o === site || o === new URL(request.url).origin;
}

export async function currentUser(request, env) {
  const t = cookies(request)[SESSION_COOKIE];
  if (!t) return null;
  const now = Date.now();
  const row = await env.DB.prepare(
    'SELECT u.id, u.email, u.name, u.reminders FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires > ?'
  ).bind(await sha256(t), now).first();
  return row || null;
}

export async function startSession(env, userId) {
  const t = token();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires, created) VALUES (?, ?, ?, ?)').bind(await sha256(t), userId, now + SESSION_DAYS * 864e5, now),
    env.DB.prepare('UPDATE users SET last_login = ? WHERE id = ?').bind(now, userId),
    env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(now),
  ]);
  return cookie(SESSION_COOKIE, t, SESSION_DAYS * 86400);
}

// Find or create the account for a verified email (and Google id when signing in with Google).
export async function upsertUser(env, { email, name = null, googleSub = null }) {
  email = email.trim().toLowerCase();
  let u = googleSub ? await env.DB.prepare('SELECT * FROM users WHERE google_sub = ?').bind(googleSub).first() : null;
  if (!u) u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  if (u) {
    if (googleSub && !u.google_sub) await env.DB.prepare('UPDATE users SET google_sub = ? WHERE id = ?').bind(googleSub, u.id).run();
    if (name && !u.name) await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, u.id).run();
    return u.id;
  }
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO users (id, email, name, google_sub, created) VALUES (?, ?, ?, ?, ?)').bind(id, email, name, googleSub, Date.now()).run();
  return id;
}

export const redirect = (to, setCookies = []) => {
  const h = new Headers({ Location: to, 'Cache-Control': 'no-store' });
  for (const c of setCookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
};

export async function sendEmail(env, to, subject, text, html) {
  if (!env.RESEND_API_KEY) throw new Error('email is not set up (RESEND_API_KEY missing)');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: env.EMAIL_FROM || 'Big Game Planner <login@biggameplanner.com>', to: [to], subject, text, html }),
  });
  if (!r.ok) throw new Error('email send failed: ' + r.status + ' ' + (await r.text()).slice(0, 200));
}
