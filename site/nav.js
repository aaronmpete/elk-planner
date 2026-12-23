// Site menu: a bar across the top of every page with the planners, Shortlist, Plan, Deadlines and Account.
// Wide screens show the links in the bar; phones get a menu button that opens a panel.
(() => {
  const STATES = [['Idaho', 'idaho', 'id'], ['Montana', 'montana', 'mt'], ['Oregon', 'oregon', 'or'], ['Washington', 'washington', 'wa'], ['Wyoming', 'wyoming']];  // a code = waterfowl forecast covers it
  const here = location.pathname;
  const mk = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v); }
    for (const c of kids) if (c != null) e.append(c);
    return e;
  };
  const link = (href, text, cls) => mk('a', { href, class: [cls, here === href || (href !== '/' && here.startsWith(href)) ? 'on' : null].filter(Boolean).join(' ') || null, 'aria-current': here === href ? 'page' : null, text });
  const count = () => { try { return (JSON.parse(localStorage.getItem('bgp-shortlist') || '[]') || []).length; } catch (e) { return 0; } };

  const wfLink = (code) => { const a = mk('a', { href: '/waterfowl/?st=' + code, text: 'Waterfowl' }); if (here.startsWith('/waterfowl/') && new URLSearchParams(location.search).get('st') === code) a.className = 'on'; return a; };
  const planners = mk('div', { class: 'bgn-planners' }, ...STATES.map(([name, slug, code]) => mk('div', { class: 'bgn-state' },
    mk('span', { class: 'bgn-sname', text: name }), link(`/${slug}/elk/`, 'Elk'), link(`/${slug}/deer/`, 'Deer'), code ? wfLink(code) : mk('span', { class: 'bgn-none' }))));
  const drop = mk('details', { class: 'bgn-drop' }, mk('summary', { text: 'States' }), planners);
  const sl = link('/compare/', 'Saved'); sl.append(mk('span', { class: 'bgn-count', text: ' (' + count() + ')' }));
  const acct = link('/account/', 'Sign in', 'ep-acct');
  const links = mk('div', { class: 'bgn-links' }, link('/', 'Find a hunt'), drop, link('/waterfowl/', 'Waterfowl'), link('/deadlines/', 'Deadlines'), link('/plan/', 'Draw plan'), sl, acct);
  const btn = mk('button', { type: 'button', class: 'bgn-btn', 'aria-expanded': 'false', 'aria-controls': 'bgn-panel', 'aria-label': 'Menu' }, mk('span'), mk('span'), mk('span'));
  const panel = mk('div', { class: 'bgn-panel', id: 'bgn-panel', hidden: '' },
    mk('div', { class: 'bgn-plinks' }, link('/', 'Find a hunt'), link('/waterfowl/', 'Waterfowl'), link('/deadlines/', 'Deadlines'), link('/plan/', 'Draw plan'), link('/compare/', 'Saved (' + count() + ')'), link('/account/', 'Sign in', 'ep-acct')),
    mk('p', { class: 'bgn-h', text: 'States' }), planners.cloneNode(true),
    null);
  const bar = mk('nav', { class: 'bgn', 'aria-label': 'Site' }, mk('div', { class: 'bgn-in' }, mk('a', { href: '/', class: 'bgn-brand', text: 'Big Game Planner' }), links, btn), panel);

  const close = () => { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); bar.classList.remove('open'); };
  btn.addEventListener('click', () => { const o = panel.hidden; panel.hidden = !o; btn.setAttribute('aria-expanded', String(o)); bar.classList.toggle('open', o); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { close(); drop.open = false; } });
  document.addEventListener('click', (e) => { if (!drop.contains(e.target)) drop.open = false; if (!bar.contains(e.target)) close(); });
  window.addEventListener('storage', () => { sl.lastChild.textContent = ' (' + count() + ')'; });
  document.body.prepend(bar);

  // Shortlist, Plan, Deadlines and Account: the crumb trail shows the state and species you came from, to go back
  if (!/^\/(idaho|montana|oregon|washington|wyoming)\//.test(here)) {
    let last = null;
    try { last = JSON.parse(localStorage.getItem('bgp-last') || 'null'); } catch (e) { /* ignore */ }
    const home = document.querySelector('.ep-crumb a[href="/"]');
    if (last && last.slug && home) {
      home.after(' / ', mk('a', { href: '/#species=' + last.sp, text: last.st }), ' / ', mk('a', { href: '/' + last.slug + '/' + last.sp + '/', text: last.spName }));
    }
  }
})();
