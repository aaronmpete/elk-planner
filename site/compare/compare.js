// Shortlist comparison: every unit and draw hunt starred on the planner pages, side by side,
// (Deadlines have their own page, /deadlines/.)
// The list lives in this browser (localStorage 'bgp-shortlist'); a share link carries it in the URL.
{
const SL_KEY = 'bgp-shortlist';
const box = document.getElementById('cmp');
const el = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null) e.append(c);
  return e;
};
// Under 1%, show a decimal so a sliver of public land reads 0.5%, not 0%.
const pct = (v, f) => (v == null || isNaN(v)) ? '—' : d3.format(f || (v > 0 && v < 0.0095 ? '.1%' : '.0%'))(v);
const comma = d3.format(',');
const slGet = () => { try { const a = JSON.parse(localStorage.getItem(SL_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const slSet = (a) => { try { localStorage.setItem(SL_KEY, JSON.stringify(a)); } catch (e) { /* storage may be off */ } };
const slKey = (it) => it.code + '|' + it.k + '|' + it.id;
const oneIn = (p) => p == null ? '—' : p <= 0 ? 'None drawn' : p >= 0.995 ? 'Everyone drew' : p >= 0.1 ? pct(p) : '1 in ' + comma(Math.round(1 / p));
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return { y, m, d, t: MON[m - 1] + ' ' + d }; };
const range = (a, b) => {
  if (!a) return '—';
  const x = day(a), y = b ? day(b) : null;
  if (!y || a === b) return x.t;
  return (x.m === y.m && x.y === y.y ? x.t + '–' + y.d : x.t + ' – ' + y.t) + (y.y !== x.y ? ', ' + y.y : '');
};
const STATES = { id: 'Idaho', mt: 'Montana', or: 'Oregon', wa: 'Washington', wy: 'Wyoming' };
const WCLASS = { archery: 'archery', muzzleloader: 'muzzleloader', modern: 'rifle', rifle: 'rifle' };
const WNAME = { archery: 'Archery', muzzleloader: 'Muzzleloader', rifle: 'Rifle / modern firearm' };

// A list shared by link (#l=...) is shown as is, with a button to save it.
let shared = null;
try {
  const h = new URLSearchParams(location.hash.slice(1)).get('l');
  if (h) shared = JSON.parse(decodeURIComponent(escape(atob(h))));
} catch (e) { shared = null; }
let weapon = 'rifle';

const files = {};
const getJson = (url) => fetch(url).then((r) => r.ok ? r.json() : null).catch(() => null);
async function loadCode(code) {
  if (!files[code]) files[code] = Promise.all([getJson('/data/' + code + '.json'), getJson('/data/' + code + '-regs.json'), getJson('/data/' + code + '-migration.json')])
    .then(([d, regs, mig]) => ({ d, regs, mig }));
  return files[code];
}

// 5-year figures for one unit and weapon class, pooled the same way as the planner.
function unitFigures(d, unit, wclass) {
  const C = d.config, last = C.lastYear, cols = d.harvest.cols;
  const w = C.weapons.find((x) => WCLASS[x.key] === wclass) || (C.methodWord ? C.weapons.find((x) => x.key === 'all') || C.weapons[0] : null);   // Wyoming, Montana: by residency, not weapon
  if (!w) return null;
  const rows = d.harvest.rows.map((a) => Object.fromEntries(cols.map((c, i) => [c, a[i]])))
    .filter((r) => r.unit === unit && r.method === w.key && r.year > last - 5);
  if (!rows.length) return { weapon: w };
  const N = d3.sum(rows, (r) => r.hunters), H = d3.sum(rows, (r) => r.harvest);
  const ant = rows.filter((r) => r.antlered != null), six = ant.filter((r) => r.sixPct != null);
  const sixDen = d3.sum(rows.filter((r) => r.sixPct != null || !r.antlered), (r) => r.hunters);
  const bulls = d3.sum(six, (r) => r.antlered);
  return {
    weapon: w, hunters: N / rows.length, success: N ? H / N : null,
    males: d3.sum(ant, (r) => r.hunters) ? d3.sum(ant, (r) => r.antlered) / d3.sum(ant, (r) => r.hunters) : null,
    trophy: bulls >= 10 && sixDen ? d3.sum(six, (r) => r.antlered * r.sixPct / 100) / sixDen : null,
    years: (last - 4) + '–' + last
  };
}

// Tap a column heading to sort that table A to Z (or high to low), again to reverse. Blank values go last.
const SORT = { u: { k: null, dir: 1 }, h: { k: null, dir: 1 } };
function sortableTable(which, cols, rows) {
  const S = SORT[which];
  if (S.k != null) {
    rows.sort((a, b) => {
      const x = a.v ? a.v[S.k] : null, y = b.v ? b.v[S.k] : null;
      if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
      return (typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true, sensitivity: 'base' }) : x - y) * S.dir;
    });
  }
  const head = el('tr', {}, ...cols.map((c) => {
    if (!c.k) return el('th', { class: c.l ? 'l' : null, text: c.t });
    const on = S.k === c.k;
    const th = el('th', { class: [c.l ? 'l' : '', on ? (S.dir > 0 ? 'ep-asc' : 'ep-desc') : ''].join(' ').trim() || null, tabindex: 0, 'data-field': c.k,
      'aria-sort': on ? (S.dir > 0 ? 'ascending' : 'descending') : 'none', title: 'Sort by ' + c.t.toLowerCase(), text: c.t });
    // text columns start A to Z; numbers start high to low
    const go = () => { if (on) S.dir = -S.dir; else { S.k = c.k; S.dir = c.l ? 1 : -1; } draw(); };
    th.addEventListener('click', go);
    th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    return th;
  }));
  return el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' }, el('thead', {}, head), el('tbody', {}, ...rows.map((r) => r.tr))));
}

let FILT = { st: '', sp: '' };
try { FILT = Object.assign(FILT, JSON.parse(localStorage.getItem('bgp-cmp') || '{}')); } catch (e) { /* off */ }

async function draw() {
  const list = shared || slGet();
  const head = [];
  if (shared) {
    const save = el('button', { type: 'button', class: 'ep-colbtn', text: 'Add these to my shortlist' });
    save.addEventListener('click', () => {
      const mine = slGet(), keys = new Set(mine.map(slKey));
      shared.forEach((x) => { if (!keys.has(slKey(x))) mine.push(x); });
      slSet(mine); shared = null; history.replaceState(null, '', location.pathname); draw();
    });
    head.push(el('p', { class: 'ep-note' }, 'Someone shared this list with you. ', save));
  }
  if (!list.length) {
    box.replaceChildren(...head, el('section', { class: 'ep-card' }, el('h2', { text: 'Your shortlist is empty' }),
      el('p', { text: 'Tap the ☆ next to a unit or a draw hunt on any planner page, or "Add to shortlist" on a unit page, and it shows up here to compare.' }),
      el('p', {}, el('a', { href: '/', text: 'Pick a state and species' }))));
    return;
  }
  box.replaceChildren(...head, el('p', { class: 'ep-loading', text: 'Loading…' }));
  const codes = [...new Set(list.map((x) => x.code))];
  const data = Object.fromEntries(await Promise.all(codes.map(async (c) => [c, await loadCode(c)])));
  // state, then species: filters at the top (remembered in this browser)
  const stOn = Object.keys(STATES).filter((st) => list.some((x) => x.code.slice(0, 2) === st));
  if (FILT.st && !stOn.includes(FILT.st)) FILT.st = '';
  const spOn = ['elk', 'deer'].filter((sp) => list.some((x) => x.code.slice(3) === sp && (!FILT.st || x.code.slice(0, 2) === FILT.st)));
  if (FILT.sp && !spOn.includes(FILT.sp)) FILT.sp = '';
  const keep = (x) => (!FILT.st || x.code.slice(0, 2) === FILT.st) && (!FILT.sp || x.code.slice(3) === FILT.sp);
  const seg = (aria, opts, cur, set) => el('span', { class: 'ep-seg', role: 'group', 'aria-label': aria }, ...opts.map(([v, t]) => {
    const b = el('button', { type: 'button', class: v === cur ? 'on' : null, 'aria-pressed': String(v === cur), text: t });
    b.addEventListener('click', () => { set(v); try { localStorage.setItem('bgp-cmp', JSON.stringify(FILT)); } catch (e) { /* off */ } draw(); });
    return b;
  }));
  const count = (f) => list.filter(f).length;
  const filters = el('div', { class: 'ep-controls ep-rtabs' },
    el('label', {}, el('span', { class: 'ep-lbl', text: 'State' }), seg('State', [['', 'All · ' + list.length], ...stOn.map((st) => [st, STATES[st] + ' · ' + count((x) => x.code.slice(0, 2) === st)])], FILT.st, (v) => { FILT.st = v; })),
    spOn.length > 1 || FILT.sp ? el('label', {}, el('span', { class: 'ep-lbl', text: 'Species' }), seg('Species', [['', 'Both'], ...spOn.map((sp) => [sp, (sp === 'elk' ? 'Elk' : 'Deer') + ' · ' + count((x) => x.code.slice(3) === sp && (!FILT.st || x.code.slice(0, 2) === FILT.st))])], FILT.sp, (v) => { FILT.sp = v; })) : null);
  const units = list.filter((x) => x.k === 'u' && keep(x)), hunts = list.filter((x) => x.k === 'h' && keep(x));
  const remove = (it) => {
    const b = el('button', { type: 'button', class: 'ep-star sm', 'aria-pressed': 'true', title: 'Remove from shortlist', 'aria-label': 'Remove ' + it.label + ' from shortlist', text: '★' });
    b.addEventListener('click', () => { if (shared) shared = shared.filter((x) => slKey(x) !== slKey(it)); else slSet(slGet().filter((x) => slKey(x) !== slKey(it))); draw(); });
    return b;
  };
  const out = [...head, filters];

  const wseg = el('span', { class: 'ep-seg', role: 'group', 'aria-label': 'Weapon' });
  Object.entries(WNAME).forEach(([k, t]) => {
    const b = el('button', { type: 'button', class: k === weapon ? 'on' : null, 'aria-pressed': String(k === weapon), text: t });
    b.addEventListener('click', () => { weapon = k; draw(); });
    wseg.append(b);
  });
  if (units.length) out.push(el('div', { class: 'ep-controls ep-rtabs' }, el('label', {}, el('span', { class: 'ep-lbl', text: 'Unit figures for' }), wseg)),
    el('p', { class: 'ep-cap', text: 'Unit figures are five-season averages for the weapon picked (rifle means any-weapon seasons in Idaho and modern firearm in Washington). Trophy per hunter counts 6+ point bulls for elk and 4+ point bucks for deer. General seasons lists the unit-wide seasons open to all hunters; open a unit for area seasons and restrictions.' }));
  const unitTable = (units) => {
    const cols = [{ t: '' }, { t: 'Unit', k: 'unit', l: 1 }, { t: 'Success', k: 'succ' }, { t: 'Males per hunter', k: 'males' }, { t: 'Trophy per hunter', k: 'trophy' }, { t: 'Hunters/yr', k: 'hunters' },
      { t: 'Hunters per sq mi', k: 'press' }, { t: 'Public land', k: 'pub' }, { t: 'Migration habitat', k: 'mig' }, { t: 'General seasons', k: 'seasons', l: 1 }, { t: 'Tag', k: 'tag', l: 1 }];
    const rows = [];
    const tb = { append: (tr, v) => rows.push({ tr, v }) };
    units.forEach((it) => {
      const D = data[it.code] || {}, d = D.d;
      if (!d) { tb.append(el('tr', {}, el('td', {}, remove(it)), el('td', { class: 'l', colspan: cols.length - 1, text: it.label + ' (data not available)' })), null); return; }
      const C = d.config, info = d.units.find((u) => u.unit === it.id) || {};
      const f = unitFigures(d, it.id, weapon) || {};
      const sp = Object.assign({ males: 'bulls', trophy: '6+' }, C.species || {});
      const sqmi = info.areaKm2 ? info.areaKm2 * 0.386102 : null;
      const mig = D.mig && D.mig.units ? D.mig.units[it.id] : null;
      const ru = D.regs && D.regs.units ? D.regs.units[it.id] : null;
      const seasons = ru ? ru.general.filter((s) => f.weapon && s.w === f.weapon.key && (!s.who || /open to all/i.test(s.who)) && !s.where) : [];
      let tag = '';
      if (C.tagMode === 'draw') {
        const z = (d.zones || []).find((x) => x.zone === info.zone);
        tag = z ? z.zone + ' zone: NR draw ' + Object.entries(z.draw || {}).filter(([, v]) => v != null).map(([k, v]) => k + ' ' + pct(v)).join(', ') : '';
      } else if (info.area) tag = info.area;
      const press = f.hunters != null && sqmi ? f.hunters / sqmi : null;
      const v = { unit: it.label, succ: f.success, males: f.males, trophy: f.trophy, hunters: f.hunters, press, pub: info.publicShare, mig: mig ? mig.wc : null,
        seasons: seasons.length ? seasons[0].open : null, tag: tag || null };
      tb.append(el('tr', {},
        el('td', {}, remove(it)),
        el('td', { class: 'l' }, el('a', { href: it.path, text: it.label }), el('div', { class: 'ep-sub', text: it.state + ' ' + it.species.toLowerCase() + (f.weapon ? ' · ' + f.weapon.label + ', ' + (f.years || '') : ' · no ' + WNAME[weapon].toLowerCase() + ' season') })),
        el('td', {}, el('b', { text: pct(f.success, '.1%') })),
        el('td', { text: pct(f.males, '.1%') }),
        el('td', {}, pct(f.trophy, '.1%'), el('div', { class: 'ep-sub', text: sp.trophy + ' ' + sp.males })),
        el('td', { text: f.hunters != null ? comma(Math.round(f.hunters)) : '—' }),
        el('td', { text: f.hunters != null && sqmi ? d3.format('.2f')(f.hunters / sqmi) : '—' }),
        el('td', { text: pct(info.publicShare) }),
        el('td', { text: mig ? pct(mig.wc) + ' winter range or corridor' : '—' }),
        el('td', { class: 'l', text: seasons.length ? seasons.map((s) => range(s.open, s.close) + ' ' + (s.legal || '')).join('; ') : '—' }),
        el('td', { class: 'l', text: tag || '—' })), v);
    });
    return [el('h3', { text: 'Units' }), sortableTable('u', cols, rows)];
  };

  const huntTable = (hunts) => {
    const cols = [{ t: '' }, { t: 'Hunt', k: 'hunt', l: 1 }, { t: 'Units', k: 'units', l: 1 }, { t: 'Dates', k: 'dates', l: 1 }, { t: 'Legal', k: 'legal', l: 1 },
      { t: 'Permits', k: 'permits' }, { t: 'Draw odds', k: 'odds' }, { t: 'Success', k: 'succ' }, { t: 'Odds × success', k: 'combo' }];
    const rows = [];
    const tb = { append: (tr, v) => rows.push({ tr, v }) };
    hunts.forEach((it) => {
      const D = data[it.code] || {}, R = D.regs;
      const h = R && R.hunts ? R.hunts[it.id] || Object.values(R.hunts).find((x) => String(x.num) === String(it.id)) : null;   // saved by hunt number
      if (!h) { tb.append(el('tr', {}, el('td', {}, remove(it)), el('td', { class: 'l', colspan: cols.length - 1, text: it.label + ' is not in this year\'s hunt list' })), null); return; }
      const odds = h.draw && h.draw.odds != null ? h.draw.odds : h.last && h.last.odds != null ? h.last.odds : null;
      const succ = h.last && h.last.success != null ? h.last.success : null;
      const nr = h.draw && h.draw.nrApps ? Math.min(1, (h.draw.nrDrew || 0) / h.draw.nrApps) : null;
      const v = { hunt: String(h.num) + ' ' + (h.name || ''), units: h.units.join(', '), dates: h.dates.length ? h.dates[0][0] : null, legal: h.legal || null,
        permits: h.permits, odds, succ, combo: odds != null && succ != null ? odds * succ : null };
      tb.append(el('tr', {},
        el('td', {}, remove(it)),
        el('td', { class: 'l' }, el('a', { href: '/' + ({ id: 'idaho', mt: 'montana', or: 'oregon', wa: 'washington', wy: 'wyoming' })[it.code.slice(0, 2)] + '/' + it.code.slice(3) + '/hunt/#n=' + encodeURIComponent(h.num), text: 'Hunt ' + h.num }), ' ', el('b', { text: h.name }),
          el('div', { class: 'ep-sub', text: it.state + ' ' + it.species.toLowerCase() + ' · ' + (h.method || '') + (h.category ? ' · ' + h.category : '') })),
        el('td', { class: 'l', text: h.units.length > 8 ? h.units.slice(0, 8).join(', ') + ' +' + (h.units.length - 8) : h.units.join(', ') }),
        el('td', { class: 'l', text: h.dates.map((x) => range(x[0], x[1])).join('; ') }),
        el('td', { class: 'l', text: (h.legal || '—') + (h.who && !/open to all/i.test(h.who) ? ' · ' + h.who : '') }),
        el('td', { text: h.permits != null ? comma(h.permits) : '—' }),
        el('td', {}, el('b', { text: oneIn(odds) }), el('div', { class: 'ep-sub', text: h.draw ? R.year + ' draw' + (nr != null ? ' · NR ' + oneIn(nr) : '') : h.last ? h.last.year + ' permits ÷ applications' : '' })),
        el('td', {}, pct(succ), h.last && h.last.p4 != null ? el('div', { class: 'ep-sub', text: pct(h.last.p4) + ' of bucks 4+ pt' }) : null),
        el('td', { text: odds != null && succ != null ? pct(odds * succ, '.1%') : '—' })), v);
    });
    const st = hunts[0].code.slice(0, 2);
    const cap = st === 'wa' ? 'Odds are last season\'s permits ÷ applications for the same hunt; the draw is weighted by your points (points squared), so your own odds can be well above or below that.'
      : st === 'id' ? 'Odds are first-choice applicants who drew in the current year\'s draw.'
      : st === 'wy' ? 'Odds are first-choice applicants who drew in the latest draw (nonresidents shown separately).'
      : st === 'or' ? 'Odds are first-choice applicants who drew in ODFW\'s latest preference point draw.'
      : 'Odds are applicants who drew in FWP\'s latest drawing.';
    return [el('h3', { text: 'Draw hunts' }), el('p', { class: 'ep-cap', text: cap + ' Success is last season\'s. ' }, el('a', { href: '/plan/', text: 'See when you\'d likely draw them →' })),
      sortableTable('h', cols, rows)];
  };

  // One card per state, units then draw hunts
  const byState = Object.keys(STATES).filter((st) => units.concat(hunts).some((x) => x.code.slice(0, 2) === st));
  for (const st of byState) {
    const us = units.filter((x) => x.code.slice(0, 2) === st), hs = hunts.filter((x) => x.code.slice(0, 2) === st);
    const n = us.length + hs.length;
    out.push(el('section', { class: 'ep-card' }, el('h2', { text: STATES[st] + ' · ' + n + (n === 1 ? ' item' : ' items') }),
      ...(us.length ? unitTable(us) : []), ...(hs.length ? huntTable(hs) : [])));
  }

  const share = el('button', { type: 'button', class: 'ep-colbtn', text: 'Copy a link to this list' });
  share.addEventListener('click', async () => {
    const url = location.origin + '/compare/#l=' + btoa(unescape(encodeURIComponent(JSON.stringify(list))));
    try { await navigator.clipboard.writeText(url); share.textContent = 'Link copied'; } catch (e) { prompt('Copy this link:', url); }
  });
  const clear = el('button', { type: 'button', class: 'ep-colbtn', text: 'Clear the list' });
  clear.addEventListener('click', () => { if (shared) { shared = null; history.replaceState(null, '', location.pathname); } else if (confirm('Remove everything from your shortlist?')) slSet([]); draw(); });
  out.push(el('p', { class: 'ep-dlrow' }, share, ' ', clear));
  box.replaceChildren(...out);
}

draw();
window.addEventListener('storage', (e) => { if (e.key === SL_KEY && !shared) draw(); });
window.addEventListener('hashchange', () => location.reload());
}
