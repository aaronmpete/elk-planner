// The simple layer: one 1-10 rating per hunt, plain-words reasons, and how to get the tag.
// Reads /data/finder.json (pipeline/finder.py). Used by the home page's Hunt Finder, each planner's
// top picks and "The short version" on every unit page, so a unit reads the same everywhere.
window.BGP = (() => {
  const V = (() => { const s = document.currentScript && document.currentScript.src.match(/\?v=\d+/); return s ? s[0] : ''; })();
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k === 'on') e.addEventListener('click', v); else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== '') e.append(c);
    return e;
  };
  const get = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
  const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage off */ } };

  // ---------- who's asking: remembered in this browser and shared by every page ----------
  const me = Object.assign({ home: '', sp: 'elk', w: 'r', goal: 'all' }, get('bgp-me', {}));
  const saveMe = (o) => { Object.assign(me, o); put('bgp-me', me); };
  const drive = () => get('bgp-drive', {});

  const STATES = { id: 'Idaho', mt: 'Montana', or: 'Oregon', wa: 'Washington', wy: 'Wyoming' };
  const WEAPONS = [['r', 'Rifle'], ['a', 'Bow'], ['m', 'Muzzleloader']];
  const GOALS = [['all', 'A bit of everything'], ['meat', 'Fill the freezer'], ['big', 'A big one'], ['quiet', 'Get away from people']];
  const KEYW = { r: { wa: 'modern', id: 'rifle', or: 'rifle', mt: 'all', wy: 'all' }, a: { wa: 'archery', id: 'archery', or: 'archery', mt: 'all', wy: 'all' }, m: { wa: 'muzzleloader', id: 'muzzleloader', or: 'archery', mt: 'all', wy: 'all' } };
  const wOf = (method) => ({ modern: 'r', rifle: 'r', archery: 'a', muzzleloader: 'm' })[method] || 'x';
  const SP = { elk: { one: 'elk', male: 'bull', big: '6-point or better bull' }, deer: { one: 'deer', male: 'buck', big: '4-point or better buck' } };

  const json = (u) => fetch(u + V).then((r) => { if (!r.ok) throw new Error(u); return r.json(); });
  let P = null, D = null;
  const load = () => P || (P = Promise.all([json('/data/finder.json'), json('/data/fees.json').catch(() => null), json('/data/deadlines.json').catch(() => null)]).then(([f, fees, dl]) => {
    D = { f, fees, dl: (dl && dl.items) || [], sp: {}, cut: {}, mid: {} };
    for (const k of Object.keys(f.species)) {
      D.sp[k] = f.species[k].map((r) => { const o = Object.fromEntries(f.cols.map((c, i) => [c, r[i]])); o.sp = k; return o; });
      const d = D.sp[k].map((h) => h.den).filter((v) => v != null).sort((a, b) => a - b);
      D.cut[k] = [d[Math.floor(d.length / 3)], d[Math.floor(2 * d.length / 3)]];
      // the middle hunt for each weapon: at or above it is good news
      for (const [f1, ws] of [['succ', ['a', 'm', 'rx']], ['big', ['a', 'm', 'rx']]]) for (const w of ws) { const v = D.sp[k].filter((h) => w.includes(h.w) && h[f1] != null).map((h) => h[f1]).sort((a, b) => a - b); D.mid[k + f1 + w] = v[Math.floor(v.length / 2)]; }
    }
    return D;
  }));

  // ---------- the rating ----------
  const score = (h, goal) => h.sc[D.f.goals.indexOf(goal)];
  const rating = (h, goal) => { const s = score(h, goal || me.goal); return s == null ? null : Math.max(1, Math.min(10, Math.ceil(s / 10))); };
  const word = (r) => r >= 8 ? 'Excellent' : r >= 6 ? 'Good' : r >= 4 ? 'Fair' : 'Tough';
  const tone = (r) => r >= 8 ? 'a' : r >= 6 ? 'b' : r >= 4 ? 'c' : 'd';
  const badge = (r, small) => el('div', { class: 'rt rt-' + tone(r) + (small ? ' rt-s' : ''), role: 'img', 'aria-label': 'Rated ' + r + ' out of 10, ' + word(r) }, el('b', { text: r }), el('span', { text: '/10' }), el('i', { text: word(r) }));

  // ---------- plain words ----------
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = (iso) => { const [, m, d] = iso.split('-').map(Number); return MON[m - 1] + ' ' + d; };
  const span = (a, b) => !a ? day(b) : a.slice(0, 7) === b.slice(0, 7) ? day(a) + '–' + +b.slice(8) : day(a) + ' – ' + day(b);
  const today = () => { const t = new Date(); return new Date(t - t.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  const pc = (v) => Math.round(v * 100) + '%';
  const usd = (v) => '$' + Math.round(v).toLocaleString('en-US');
  const oneIn = (s) => s >= 0.95 ? 'Nearly every hunter' : s >= 0.45 ? 'About ' + Math.round(s * 10) + ' in 10 hunters' : s >= 0.29 ? 'About 1 in 3 hunters' : s > 0 ? 'About 1 in ' + Math.round(1 / s) + ' hunters' : 'Almost no hunters';
  const crowd = (h) => h.den == null ? null : h.den <= D.cut[h.sp][0] ? 'Few people' : h.den <= D.cut[h.sp][1] ? 'Some company' : 'Crowded';
  const unitWord = (st) => D.f.states[st].unit;
  const name = (h) => unitWord(h.st) + ' ' + h.u + (h.n ? ' ' + h.n : '');
  const slug = (u) => String(u).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const unitUrl = (st, sp, u) => '/' + D.f.states[st].slug + '/' + sp + '/unit/' + slug(u) + '/';
  const url = (h, w) => unitUrl(h.st, h.sp, h.u) + '#u=' + encodeURIComponent(h.u) + '&w=' + KEYW[w || me.w][h.st] + '&y=5' + (h.st === 'id' ? '&r=' + (me.home === 'id' ? 'r' : 'nr') + (h.tg ? '&t=' + h.tg[0] : '') : '');

  // Straight line to the unit's edge x 1.25 for roads at 55 mph, the same rule of thumb the planners use.
  const hours = (h) => {
    const ll = drive().ll; if (!ll) return null;
    const r = Math.PI / 180, a = (h.lat - ll[0]) * r, o = (h.lon - ll[1]) * r;
    const q = Math.sin(a / 2) ** 2 + Math.cos(ll[0] * r) * Math.cos(h.lat * r) * Math.sin(o / 2) ** 2;
    return Math.max(0, 7917.6 * Math.asin(Math.sqrt(q)) - Math.sqrt(h.sq / Math.PI)) * 1.25 / 55;
  };
  const hoursText = (v) => v == null ? '' : v < 0.5 ? 'close to home' : '≈ ' + Math.round(v) + ' h drive';

  // ---------- how you get the tag ----------
  const mustDraw = (h, home) => home !== h.st && ['id', 'mt', 'wy'].includes(h.st);
  const DL = { id: /nonresident general/i, mt: /nonresident general/i, 'wy-elk': /nonresident elk/i, 'wy-deer': /nonresident deer/i };
  const nextDraw = (h) => {
    const re = DL[h.st] || DL[h.st + '-' + h.sp], t = today();
    return re ? D.dl.filter((x) => x.state === h.st && x.species.includes(h.sp) && re.test(x.what) && x.closes >= t).sort((a, b) => a.closes < b.closes ? -1 : 1)[0] || null : null;
  };
  const how = (h, home) => {
    const sp = SP[h.sp].one, draw = mustDraw(h, home);
    if (draw) {
      const n = nextDraw(h), lic = h.st === 'mt' ? 'general combination license' : h.st === 'wy' ? 'region general license' : (h.sp === 'elk' && h.tg ? h.tg.split('').join(' or ') + ' elk tag' : 'deer tag');
      return { draw, head: 'You have to draw it', odds: h.od,
        text: 'Nonresidents apply for ' + (/^A/.test(lic) ? 'an ' : 'a ') + lic + '.' + (h.od != null ? ' ' + (h.od >= 0.995 ? 'Everyone who applied drew' : pc(h.od) + ' of applicants drew') + ' in 2026.' : ''),
        when: n ? 'Apply ' + (n.opens ? (n.opens <= today() ? 'now, by ' + day(n.closes) : span(n.opens, n.closes)) : 'by ' + day(n.closes)) + (n.confirmed ? '' : ' (expected)') + (/leftover/i.test(n.what) ? ', leftover tags only' : '') : 'The next application dates aren’t out yet' };
    }
    let text = 'Buy your ' + sp + ' tag over the counter. No draw.';
    if (h.st === 'id' && h.sp === 'elk' && h.tg) text = 'Buy ' + (h.tg[0] === 'A' ? 'an A' : 'a B') + (h.tg.length > 1 ? ' or B' : '') + ' elk tag for the ' + h.z + ' zone.' + (h.cap ? ' This zone’s tags are limited and can sell out, so be ready when they go on sale in July.' : ' No draw.');
    if (h.st === 'wa' && h.sp === 'elk' && h.z) text = 'Buy ' + (h.z === 'Eastside' ? 'an ' : 'a ') + h.z + ' elk tag over the counter. No draw.';
    if (h.st === 'mt' || h.st === 'wy') text = 'Buy a general ' + sp + ' license over the counter. No draw.';
    return { draw, head: 'Buy it over the counter', text, when: null };
  };
  const cost = (h, home) => {
    const f = D.fees && D.fees.states[h.st] && D.fees.states[h.st][h.sp]; if (!f) return null;
    return f[home === h.st ? 'res' : 'nr'].filter((x) => x.need !== 'opt').reduce((s, x) => s + x.$, 0);
  };
  const season = (h) => {
    if (!h.d.length) return null;
    const past = h.d[h.d.length - 1][1] < today();
    return { label: past ? 'Last season (' + h.d[0][0].slice(0, 4) + ')' : 'Season', text: h.d.map(([a, b]) => span(a, b)).join(', '), past };
  };

  const mid = (h, f) => h[f] >= D.mid[h.sp + f + ({ a: 'a', m: 'm' }[h.w] || 'rx')] ? '+' : '!';
  // ✓ at or better than the middle of the pack, ! below it or something to watch for.
  const why = (h, home, w) => {
    const yrs = D.f.states[h.st].years[h.sp], s = SP[h.sp], out = [];
    out.push([mid(h, 'succ'), oneIn(h.succ) + ' got ' + (h.sp === 'elk' ? 'an elk' : 'a deer') + ' each season (' + (h.succ * 100).toFixed(h.succ < 0.1 ? 1 : 0) + '%, ' + yrs + ').']);
    if (h.big) out.push([mid(h, 'big'), 'About ' + '1 in ' + Math.round(1 / h.big) + ' hunters took a ' + s.big + '.']);
    const c = crowd(h);
    if (c) out.push([c === 'Crowded' ? '!' : '+', c + ': about ' + h.hy.toLocaleString('en-US') + ' hunters a year, or ' + (h.den < 1 ? 'one for every ' + (h.den ? Math.round(1 / h.den * 10) / 10 : '?') + ' square miles' : h.den.toFixed(1) + ' per square mile') + ' of public land.']);
    if (h.pub != null) out.push(h.pub >= 0.4 ? ['+', pc(h.pub) + ' public land.'] : h.pub >= 0.15 ? ['!', 'Only ' + pc(h.pub) + ' public land. Check where you can go before you commit.'] : ['!', 'Mostly private: only ' + pc(h.pub) + ' public land. You’d need a landowner’s permission for most of it, so it can’t rate above 5.']);
    if (h.w === 'x' && (w || me.w) !== 'r') out.push(['!', STATES[h.st] + ' counts all weapons together, so expect lower success with a ' + ((w || me.w) === 'a' ? 'bow' : 'muzzleloader') + '.']);
    if (h.wild >= 0.1) out.push(['!', pc(h.wild) + ' of it is wilderness: no roads or vehicles, so you walk or ride a horse in.' + (h.st === 'wy' && home !== 'wy' ? ' Wyoming makes nonresidents bring a licensed guide or a resident to hunt there.' : '')]);
    return out;
  };
  const oneLine = (h) => [oneIn(h.succ) + ' got ' + (h.sp === 'elk' ? 'an elk' : 'a deer'), h.pub != null ? pc(h.pub) + ' public' : null, crowd(h) ? crowd(h).toLowerCase() : null, h.wild >= 0.5 ? 'mostly wilderness' : null].filter(Boolean).join(' · ');

  // ---------- shortlist (same list the planners use) ----------
  const item = (h) => ({ k: 'u', code: h.st + '-' + h.sp, id: h.u, label: name(h), state: STATES[h.st], species: h.sp === 'elk' ? 'Elk' : 'Deer', path: '/' + D.f.states[h.st].slug + '/' + h.sp + '/unit/#u=' + encodeURIComponent(h.u) });
  const star = (h) => {
    const it = item(h), same = (x) => x.code === it.code && x.k === it.k && x.id === it.id;
    const has = () => get('bgp-shortlist', []).some(same);
    const b = el('button', { type: 'button', class: 'pk-star' });
    const paint = () => { const on = has(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.textContent = on ? '★ Saved' : '☆ Save'; };
    b.addEventListener('click', () => {
      const a = get('bgp-shortlist', []), i = a.findIndex(same); if (i >= 0) a.splice(i, 1); else a.push(it);
      put('bgp-shortlist', a); paint(); window.dispatchEvent(new Event('storage'));
    });
    paint(); return b;
  };

  const card = (h, i, o) => {
    const home = o.home, w = o.w, r = rating(h, o.goal), t = how(h, home), c = cost(h, home), hr = hoursText(hours(h));
    return el('li', { class: 'pk' }, badge(r), el('div', { class: 'pk-b' },
      el('h3', {}, i != null ? el('span', { class: 'pk-n', text: i }) : null, el('a', { href: url(h, w), text: name(h) }), o.state === false ? null : el('span', { class: 'pk-st', text: STATES[h.st] })),
      el('p', { class: 'pk-why', text: oneLine(h) + (hr ? ' · ' + hr : '') }),
      el('p', { class: 'pk-how' + (t.draw ? ' draw' : '') }, el('b', { text: t.draw ? (t.odds != null ? pc(t.odds) + ' draw odds in 2026' : 'Draw') : 'Over the counter' }), [t.draw ? t.when : h.cap && home === h.st ? 'limited, can sell out' : null, c ? usd(c) + ' for license and tag' : null].filter(Boolean).map((x) => ' · ' + x).join(''))),
      el('div', { class: 'pk-a' }, el('a', { class: 'pk-go', href: url(h, w), text: 'See it' }), star(h)));
  };

  // Long shots go last: a draw under 1 in 4, or Wyoming wilderness a nonresident can't hunt without a guide.
  const later = (h, home) => mustDraw(h, home) && ((h.od != null && h.od < 0.25) || (h.st === 'wy' && h.wild >= 0.5)) ? 1 : 0;
  // Every hunt that fits, best first. Bow and muzzleloader leave out Montana and Wyoming (they don't report by
  // weapon) unless that's the hunter's home state or the state picked.
  const list = ({ sp, w, goal, home, st, maxH }) => D.sp[sp].filter((h) => (h.w === w || (h.w === 'x' && (w === 'r' || h.st === home || h.st === st))) && (!st || h.st === st) && score(h, goal) != null && (!maxH || hours(h) == null || hours(h) <= maxH))
    .sort((a, b) => later(a, home) - later(b, home) || score(b, goal) - score(a, goal) || b.succ - a.succ);
  const find = (st, sp, u, w) => D.sp[sp].find((h) => h.st === st && h.u === u && (h.w === w || h.w === 'x')) || null;

  const chips = (label, opts, cur, pick, cls) => el('div', { class: 'ch ' + (cls || ''), role: 'group', 'aria-label': label }, opts.map(([k, t]) => el('button', { type: 'button', class: k === cur ? 'on' : null, 'aria-pressed': String(k === cur), text: t, on: () => pick(k) })));

  return { el, me, saveMe, load, STATES, WEAPONS, GOALS, SP, KEYW, wOf, oneIn, rating, score, word, badge, why, how, cost, season, card, list, find, chips, star, name, url, unitUrl, hours, hoursText, mustDraw, usd, span, today, drive, put, get data() { return D; } };
})();
