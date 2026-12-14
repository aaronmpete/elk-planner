// Google sends people back here with a code; trade it for their verified email, then sign in.
import { cookies, upsertUser, startSession, redirect, safeNext } from '../../_lib.js';

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  let saved = {};
  try { saved = JSON.parse(cookies(request).bgp_o || '{}'); } catch (e) { /* ignore */ }
  const clear = 'bgp_o=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
  if (!url.searchParams.get('code') || !saved.state || saved.state !== url.searchParams.get('state')) return redirect('/account/?error=google', [clear]);
  const site = env.SITE_URL || url.origin;
  const tr = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: url.searchParams.get('code'), client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${site}/api/auth/google/callback`, grant_type: 'authorization_code' }),
  });
  if (!tr.ok) return redirect('/account/?error=google', [clear]);
  const tok = await tr.json();
  const ur = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } });
  if (!ur.ok) return redirect('/account/?error=google', [clear]);
  const info = await ur.json();
  if (!info.email || !info.email_verified) return redirect('/account/?error=google-email', [clear]);
  const id = await upsertUser(env, { email: info.email, name: info.name || null, googleSub: info.sub });
  const c = await startSession(env, id);
  const next = safeNext(saved.next);
  return redirect(next + (next.includes('?') ? '&' : '?') + 'signedin=1', [c, clear]);
}
