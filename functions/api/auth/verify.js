// GET ?t=: the link from the sign-in email. Marks it used, signs in (creating the account the first time).
import { sha256, upsertUser, startSession, redirect, safeNext } from '../_lib.js';

export async function onRequestGet({ request, env }) {
  const t = new URL(request.url).searchParams.get('t') || '';
  const now = Date.now();
  const row = t ? await env.DB.prepare('SELECT * FROM login_links WHERE token_hash = ?').bind(await sha256(t)).first() : null;
  if (!row || row.used || row.expires < now) return redirect('/account/?error=link');
  await env.DB.prepare('UPDATE login_links SET used = 1 WHERE token_hash = ?').bind(row.token_hash).run();
  const id = await upsertUser(env, { email: row.email });
  const c = await startSession(env, id);
  return redirect(safeNext(row.next) + (safeNext(row.next).includes('?') ? '&' : '?') + 'signedin=1', [c]);
}
