// Accounts: shows "Sign in" / "Account" in the page header, and for signed-in hunters keeps the shortlist,
// points and planner settings in sync with their account (stored in the browser as before, mirrored to the
// server). Works the same when signed out: everything stays in this browser.
(() => {
  const KEYS = { shortlist: 'bgp-shortlist', points: 'bgp-points', settings: 'bgp-settings' };
  const TS = 'bgp-sync-ts';
  const get = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  const rawSet = Storage.prototype.setItem;
  const put = (k, v) => { try { rawSet.call(localStorage, k, JSON.stringify(v)); } catch (e) { /* storage off */ } };
  let ME = null, timers = {};

  // header link: every page has an element with class ep-acct (or we add one next to the Deadlines link)
  function paintLinks() {
    let links = [...document.querySelectorAll('.ep-acct')];
    if (!links.length) {
      const dl = document.querySelector('a.ep-sllink[href="/deadlines/"]');
      if (dl) { const a = document.createElement('a'); a.className = 'ep-sllink ep-acct'; dl.after(a); links = [a]; }
    }
    for (const a of links) {
      a.href = '/account/' + (ME ? '' : '?next=' + encodeURIComponent(location.pathname + location.hash));
      a.textContent = ME ? '👤 Account' : '👤 Sign in';
    }
  }
  new MutationObserver(() => { if (document.querySelector('a.ep-sllink[href="/deadlines/"]') && !document.querySelector('.ep-acct')) paintLinks(); })
    .observe(document.documentElement, { childList: true, subtree: true });

  const slKey = (it) => it.code + '|' + it.k + '|' + it.id;
  function merge(key, local, server) {
    if (server == null) return local;
    if (local == null) return server;
    if (key === 'shortlist') {   // union, server order first
      const seen = new Set(server.map(slKey));
      return server.concat(local.filter((x) => !seen.has(slKey(x))));
    }
    if (key === 'points') return { ...local, ...server, by: { ...(local.by || {}), ...(server.by || {}) } };
    return { ...local, ...server };   // settings: per planner, server wins
  }
  async function push(key) {
    const v = get(KEYS[key]);
    const r = await fetch('/api/data', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, value: v }) });
    if (r.ok) { const ts = get(TS) || {}; ts[key] = (await r.json()).updated; put(TS, ts); }
  }
  // mirror local saves to the account (debounced)
  Storage.prototype.setItem = function (k, v) {
    rawSet.call(this, k, v);
    if (!ME || this !== localStorage) return;
    const key = Object.keys(KEYS).find((x) => KEYS[x] === k);
    if (!key) return;
    clearTimeout(timers[key]);
    timers[key] = setTimeout(() => push(key).catch(() => {}), 800);
  };

  fetch('/api/me', { credentials: 'same-origin' }).then((r) => r.ok ? r.json() : { user: null }).then(async (d) => {
    ME = d.user;
    window.BGP_ACCOUNT = d;
    paintLinks();
    if (!ME) return;
    let changed = false;
    for (const [key, ls] of Object.entries(KEYS)) {
      const local = get(ls), srv = d.data && d.data[key] ? d.data[key].value : null;
      const m = merge(key, local, srv);
      if (JSON.stringify(m) !== JSON.stringify(local)) { put(ls, m); changed = true; }
      if (JSON.stringify(m) !== JSON.stringify(srv)) push(key).catch(() => {});
    }
    if (changed) window.dispatchEvent(new Event('bgp-synced'));
  }).catch(() => paintLinks());
})();
