// POST with header X-Cron-Secret: email deadline reminders. Called once a day by a GitHub Actions schedule.
// Each signed-up hunter with reminders on gets one email per deadline 7 days out and again 1 day out, for the
// states on their shortlist (or every state if their shortlist is empty).
import { json, sendEmail } from '../_lib.js';

const DAY = 864e5;
const NAMES = { id: 'Idaho', mt: 'Montana', or: 'Oregon', wa: 'Washington', wy: 'Wyoming' };

export async function onRequestPost({ request, env }) {
  if (!env.CRON_SECRET || request.headers.get('X-Cron-Secret') !== env.CRON_SECRET) return json({ error: 'forbidden' }, 403);
  const site = env.SITE_URL || new URL(request.url).origin;
  const dl = await (await fetch(`${site}/data/deadlines.json`, { cf: { cacheTtl: 0 } })).json();
  const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  const ymd = (d) => d.toISOString().slice(0, 10);
  const due = [];
  for (const [kind, days] of [['7d', 7], ['1d', 1]]) {
    const target = ymd(new Date(today.getTime() + days * DAY));
    for (const x of dl.items) if (x.closes === target) due.push({ ...x, kind, days });
  }
  if (!due.length) return json({ ok: true, sent: 0 });
  const users = (await env.DB.prepare('SELECT u.id, u.email, d.value AS shortlist FROM users u LEFT JOIN user_data d ON d.user_id = u.id AND d.key = \'shortlist\' WHERE u.reminders = 1').all()).results || [];
  let sent = 0;
  for (const u of users) {
    let states = null;
    try { const sl = JSON.parse(u.shortlist || '[]'); if (sl.length) states = new Set(sl.map((s) => String(s.c || s.code || s).slice(0, 2))); } catch (e) { /* any */ }
    const mine = due.filter((x) => !states || states.has(x.state));
    for (const x of mine) {
      const item = x.state + ':' + x.closes + ':' + x.what;
      const done = await env.DB.prepare('SELECT 1 FROM reminders_sent WHERE user_id = ? AND item = ? AND kind = ?').bind(u.id, item, x.kind).first();
      if (done) continue;
      const when = x.days === 1 ? 'tomorrow' : 'in 7 days';
      try {
        await sendEmail(env, u.email, `${NAMES[x.state] || x.state} deadline ${when}: ${x.what}`,
          `${x.what} closes ${when} (${x.closes}).${x.confirmed ? '' : ' These dates are expected: confirm with the agency.'}\n\nDetails: ${x.url}\nAll deadlines: ${site}/deadlines/\n\nTurn these emails off any time: ${site}/account/`,
          `<p><b>${x.what}</b> closes <b>${when}</b> (${x.closes}).${x.confirmed ? '' : ' These dates are expected: confirm with the agency.'}</p><p><a href="${x.url}">Agency details</a> · <a href="${site}/deadlines/">All deadlines</a></p><p style="color:#666;font-size:13px">You get these because deadline reminders are on in your Big Game Planner account. <a href="${site}/account/">Turn them off</a>.</p>`);
        await env.DB.prepare('INSERT INTO reminders_sent (user_id, item, kind, sent) VALUES (?, ?, ?, ?)').bind(u.id, item, x.kind, Date.now()).run();
        sent++;
      } catch (e) { /* try again tomorrow */ }
    }
  }
  return json({ ok: true, due: due.length, sent });
}
