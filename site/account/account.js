// Account page: sign in with Google or an emailed link; once in, reminders, what's synced, sign out, delete.
{
const box = document.getElementById('acct');
const el = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null) e.append(c);
  return e;
};
const q = new URLSearchParams(location.search);
const next = (() => { const n = q.get('next'); return n && n.startsWith('/') && !n.startsWith('//') ? n : '/account/'; })();
const ERR = { link: 'That sign-in link has expired or was already used. Send yourself a new one.', google: 'Google sign-in didn\'t finish. Try again.',
  'google-email': 'Your Google account needs a verified email address.', 'google-setup': 'Google sign-in isn\'t switched on yet. Use the email link for now.' };
const api = (path, method, body) => fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });

function signIn() {
  const email = el('input', { type: 'email', id: 'em', required: true, autocomplete: 'email', placeholder: 'you@example.com', class: 'ep-input' });
  const msg = el('p', { class: 'ep-sub', 'aria-live': 'polite' });
  const send = el('button', { type: 'submit', class: 'ep-btn', text: 'Email me a sign-in link' });
  const form = el('form', { class: 'ep-acform' }, el('label', { for: 'em', text: 'Email' }), email, send, msg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); send.disabled = true; msg.textContent = 'Sending…';
    const r = await api('/api/auth/email', 'POST', { email: email.value, next });
    const d = await r.json().catch(() => ({}));
    send.disabled = false;
    msg.textContent = r.ok ? 'Check your email for a link from Big Game Planner. It works once, for 20 minutes.' : d.error || 'Something went wrong. Try again.';
  });
  box.replaceChildren(...[
    q.get('error') ? el('p', { class: 'ep-flag ep-bad', text: ERR[q.get('error')] || 'Sign-in didn\'t finish. Try again.' }) : null,
    el('section', { class: 'ep-card' }, el('h2', { text: 'Sign in or create an account' }),
      el('p', { class: 'ep-sub', text: 'Same steps either way: the first time you sign in, your account is made.' }),
      el('a', { class: 'ep-btn ep-google', href: '/api/auth/google?next=' + encodeURIComponent(next) }, el('b', { text: 'G' }), ' Continue with Google'),
      el('p', { class: 'ep-or', text: 'or' }), form),
    el('section', { class: 'ep-card' }, el('h2', { text: 'What an account does' }),
      el('ul', {}, el('li', { text: 'Your shortlist on every device.' }), el('li', { text: 'Your points for each state and species, so draw odds show at your points everywhere.' }),
        el('li', { text: 'Your planner settings: weapon, residency, years, priorities.' }), el('li', { text: 'Email reminders 7 days and 1 day before application deadlines (optional).' })))].filter(Boolean));
}

function account(d) {
  const u = d.user;
  const rem = el('input', { type: 'checkbox', id: 'rem', checked: u.reminders || null });
  const remMsg = el('span', { class: 'ep-sub' });
  rem.addEventListener('change', async () => { const r = await api('/api/me', 'PUT', { reminders: rem.checked }); remMsg.textContent = r.ok ? (rem.checked ? ' Saved: reminders on.' : ' Saved: reminders off.') : ' Couldn\'t save. Try again.'; });
  const sl = (d.data.shortlist && d.data.shortlist.value) || [];
  const pts = (d.data.points && d.data.points.value && d.data.points.value.by) || {};
  const sets = (d.data.settings && d.data.settings.value) || {};
  const out = el('button', { type: 'button', class: 'ep-btn ep-ghost', text: 'Sign out' });
  out.addEventListener('click', async () => { await api('/api/logout', 'POST', {}); location.href = '/account/'; });
  const del = el('button', { type: 'button', class: 'ep-btn ep-danger', text: 'Delete my account' });
  del.addEventListener('click', async () => {
    if (!confirm('Delete your account and everything saved with it? Your shortlist and points stay in this browser.')) return;
    const r = await api('/api/me', 'DELETE'); if (r.ok) location.href = '/account/';
  });
  const name = (c) => { const [st, sp] = c.split('-'); return ({ id: 'Idaho', mt: 'Montana', or: 'Oregon', wa: 'Washington', wy: 'Wyoming' }[st] || st) + ' ' + sp; };
  box.replaceChildren(...[
    q.get('signedin') ? el('p', { class: 'ep-flag ep-good', text: 'You\'re signed in. Your shortlist, points and settings now follow you to any device you sign in on.' }) : null,
    el('section', { class: 'ep-card' }, el('h2', { text: u.name || u.email }), u.name ? el('p', { class: 'ep-sub', text: u.email }) : null,
      el('p', {}, rem, el('label', { for: 'rem', text: ' Email me 7 days and 1 day before application deadlines' }), remMsg),
      el('p', { class: 'ep-sub', text: 'Reminders cover the states on your shortlist, or every state if it\'s empty.' })),
    el('section', { class: 'ep-card' }, el('h2', { text: 'Saved to your account' }),
      el('ul', {},
        el('li', {}, el('a', { href: '/compare/', text: sl.length + ' on your shortlist' })),
        el('li', { text: Object.keys(pts).length ? 'Points: ' + Object.entries(pts).map(([c, p]) => name(c) + ' ' + p).join(', ') : 'No points entered yet: set them in any draw view.' }),
        el('li', { text: Object.keys(sets).length ? 'Settings saved for ' + Object.keys(sets).map(name).join(', ') : 'Planner settings save as you use the planners.' }))),
    el('section', { class: 'ep-card' }, el('p', {}, out, ' ', del))].filter(Boolean));
}

api('/api/me', 'GET').then((r) => r.ok ? r.json() : { user: null }).then((d) => {
  if (d.user) { if (q.get('next') && q.get('signedin')) { location.replace(next); return; } account(d); } else signIn();
}).catch(() => signIn());
}
