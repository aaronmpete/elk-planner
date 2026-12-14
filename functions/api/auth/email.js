// POST {email, next}: email a one-time sign-in link (good for 20 minutes). Same answer whether or not the
// address has an account, so the form can't be used to find out who's signed up.
import { json, sha256, token, safeNext, sameOrigin, sendEmail } from '../_lib.js';

const LINK_MINUTES = 20;
const PER_HOUR = 5;

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request, env)) return json({ error: 'bad origin' }, 403);
  const b = await request.json().catch(() => ({}));
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ error: 'Enter a valid email address.' }, 400);
  const now = Date.now();
  const recent = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_links WHERE email = ? AND expires > ?').bind(email, now - 3600e3 + LINK_MINUTES * 60e3).first();
  if (recent && recent.n >= PER_HOUR) return json({ error: 'Too many sign-in emails for this address. Try again in an hour.' }, 429);
  const t = token();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO login_links (token_hash, email, expires, next) VALUES (?, ?, ?, ?)').bind(await sha256(t), email, now + LINK_MINUTES * 60e3, safeNext(b.next)),
    env.DB.prepare('DELETE FROM login_links WHERE expires < ?').bind(now - 86400e3),
  ]);
  const site = env.SITE_URL || new URL(request.url).origin;
  const link = `${site}/api/auth/verify?t=${encodeURIComponent(t)}`;
  try {
    await sendEmail(env, email, 'Your Big Game Planner sign-in link',
      `Tap this link to sign in to Big Game Planner:\n\n${link}\n\nIt works once, for ${LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.`,
      `<p>Tap the button to sign in to Big Game Planner.</p><p><a href="${link}" style="display:inline-block;padding:12px 20px;background:#1F4D3A;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Sign in</a></p><p style="color:#666;font-size:13px">It works once, for ${LINK_MINUTES} minutes. If you didn't ask for it, ignore this email.</p>`);
  } catch (e) {
    return json({ error: 'We couldn\'t send the email right now. Try Google sign-in, or try again later.' }, 502);
  }
  return json({ ok: true });
}
