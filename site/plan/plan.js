// Multi-year application plan: the draw hunts on your shortlist, your points in each state, and a yearly budget.
// For preference-point draws (Oregon, Wyoming nonresidents) it projects the points needed each year from the trend
// in past draws and works out when you'd likely draw; for weighted and random draws (Montana, Idaho, Washington,
// Wyoming residents) it shows your odds each year and the chance you've drawn by the end. Costs come from fees.json.
{
const box = document.getElementById('plan');
const el = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null && c !== false) e.append(c);
  return e;
};
const STATES = { id: 'Idaho', mt: 'Montana', or: 'Oregon', wa: 'Washington', wy: 'Wyoming' };
const WA_CATS = [   // WDFW's special permit categories, named and ordered as in the hunting pamphlet's category table
  ['Quality Deer Hunt', 'Quality Deer'], ['Buck Deer Hunt', 'Buck Deer'], ['Antlerless Deer Hunt', 'Antlerless Deer'], ['Second Deer Hunt', 'Second Deer'],
  ['Youth Deer Hunt', 'Deer - Youth Hunters'], ['Deer Hunters 65 Years and Over', 'Deer Hunters - 65 and Over'], ['Deer Hunters with Disabilities', 'Deer - Disabled Hunters'],
  ['Master Hunter Deer Hunt', 'Deer - Master Hunters'],
  ['Quality Elk Hunt', 'Quality Elk'], ['Bull Elk Hunt', 'Bull Elk'], ['Antlerless Elk Hunt', 'Antlerless Elk'], ['Youth Elk Hunt', 'Elk - Youth Hunters'],
  ['Elk Hunters 65 Years And Older', 'Elk - Hunters 65 and Over'], ['Elk Hunters with Disabilities', 'Elk - Disabled Hunters'], ['Master Hunter Elk Hunt', 'Elk - Master Hunters']];
const WA_CAT_NAME = Object.fromEntries(WA_CATS), WA_CAT_ORDER = WA_CATS.map((x) => x[0]);
const SLUG = { id: 'idaho', mt: 'montana', or: 'oregon', wa: 'washington', wy: 'wyoming' };
const usd = (v) => '$' + (Math.round(v * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
const pct = (p) => p == null ? '—' : p >= 0.995 ? '100%' : p > 0 && p < 0.01 ? '<1%' : Math.round(p * 100) + '%';
const fmt1 = (v) => (Math.round(v * 10) / 10).toString();
const get = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') ?? d; } catch (e) { return d; } };
const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage off */ } };

const SET = Object.assign({ home: '', budgets: {}, years: 5, view: '', sp: '' }, get('bgp-plan', {}));
if (!SET.budgets || typeof SET.budgets !== 'object') SET.budgets = {};
const saveSet = () => put('bgp-plan', SET);
const points = () => (get('bgp-points', {}) || {}).by || {};
const setPoints = (code, v) => {
  const p = get('bgp-points', {}) || {};
  p.by = p.by || {};
  if (v == null) delete p.by[code]; else p.by[code] = v;
  delete p.pts;
  put('bgp-points', p);
};

// ---- draw models ----
const creep = (h, who) => {
  const c = h.cut && h.cut[who];
  if (!c) return null;
  const s = Object.entries(c).filter(([, v]) => v != null).map(([y, v]) => [+y, +v]).sort((a, b) => a[0] - b[0]);
  if (!s.length) return null;
  const [ly, lv] = s[s.length - 1];
  let slope = 0;
  if (s.length >= 3) {
    const mx = s.reduce((a, d) => a + d[0], 0) / s.length, my = s.reduce((a, d) => a + d[1], 0) / s.length;
    const den = s.reduce((a, d) => a + (d[0] - mx) ** 2, 0);
    slope = den ? s.reduce((a, d) => a + (d[0] - mx) * (d[1] - my), 0) / den : 0;
  }
  return { s, year: ly, now: lv, slope, n: s.length, need: (y) => Math.max(0, lv + slope * (y - ly)) };
};
const avgDrawn = (h, who) => {
  const rows = h.points && h.points[who];
  if (!rows || !rows.length) return null;
  const d = rows.reduce((a, r) => a + r[2], 0);
  return d ? rows.reduce((a, r) => a + r[0] * r[2], 0) / d : null;
};
const oddsAt = (h, who, pts) => {
  const rows = h.points && h.points[who];
  if (!rows || !rows.length) return null;
  let r = rows.filter((x) => x[0] <= pts).pop() || rows[0];
  return r[1] ? r[2] / r[1] : null;
};
// Oregon and Wyoming hold back a quarter of the tags for a random draw open to everyone, so you can draw
// before you reach the points cutoff. This is the share of applicants below the cutoff who drew last time.
const randomRate = (h, who, cut) => {
  const rows = (h.points && h.points[who] || []).filter((r) => r[0] < cut);
  const a = rows.reduce((t, r) => t + r[1], 0), d = rows.reduce((t, r) => t + r[2], 0);
  return a ? Math.min(1, d / a) : 0;
};
const flatOdds = (h, who) => {
  const d = h.draw || {}, l = h.last || {};
  if (who === 'res' && d.resApps) return Math.min(1, (d.resDrew || 0) / d.resApps);
  if (who === 'nr' && d.nrApps) return Math.min(1, (d.nrDrew || 0) / d.nrApps);
  return d.odds ?? l.odds ?? null;
};
// How each state's draw treats points (for the wording and for what happens to points after a draw)
const RULES = {
  wy: { res: 'random', nr: 'pref' }, or: { res: 'pref', nr: 'pref' }, mt: { res: 'bonus', nr: 'bonus' },
  id: { res: 'random', nr: 'random' }, wa: { res: 'points', nr: 'points' }
};
function model(st, h, who) {
  const rule = RULES[st][who];
  const cr = creep(h, who);
  if (rule === 'pref' && cr) return { kind: 'pref', cr, rnd: randomRate(h, who, cr.now) };
  if (h.points && h.points[who] && h.points[who].length) return { kind: 'table', earn: rule !== 'random' };
  return { kind: 'flat', p: flatOdds(h, who), earn: rule !== 'random' };
}

// ---- costs ----
function costs(fees, st, sp, who) {
  const items = (((fees.states || {})[st] || {})[sp] || {})[who] || [];
  const sum = (f) => items.filter(f).reduce((a, x) => a + x.$, 0);
  const base = sum((x) => x.need === 'apply'), app = sum((x) => /application/i.test(x.t) && x.need !== 'apply');
  const pointOnly = sum((x) => /preference point$|^preference point/i.test(x.t) && !/combination/i.test(x.t));
  const tag = sum((x) => x.need === 'hunt');
  // Montana: the optional bonus point fee is what earns a point, so a points plan pays it every year
  const bonus = RULES[st] && RULES[st][who] === 'bonus' ? sum((x) => /^bonus point/i.test(x.t)) : 0;
  return { apply: base + app + bonus, point: pointOnly || base + app + bonus, draw: base + app + bonus + tag, pointOnly: !!pointOnly };
}

function simulate(group, fees, Y0, H) {
  const { code, st, sp, who, hunts } = group;
  const C = costs(fees, st, sp, who);
  let P = group.pts;
  const years = [], drawn = new Set();
  let miss = 1;   // chance you still haven't drawn your top choice (weighted and random draws)
  for (let k = 0; k < H; k++) {
    const y = Y0 + k;
    const left = hunts.filter((x) => !drawn.has(x.key));
    if (!left.length) { years.push({ y, act: 'done', cost: 0, note: 'Nothing left on your list here' }); continue; }
    const top = left[0];
    if (top.m.kind === 'pref') {
      const hit = left.find((x) => x.m.kind === 'pref' && P >= x.m.cr.need(y) - 1e-9);
      if (hit) {
        years.push({ y, act: 'draw', hunt: hit, cost: C.draw, pts: P, need: hit.m.cr.need(y) });
        drawn.add(hit.key);
        P = 0;   // preference points are spent when you draw
      } else {
        // still a long shot in the random quarter of the draw (unless you only buy a point)
        const p = C.pointOnly ? 0 : top.m.rnd || 0;
        miss *= 1 - p;
        years.push({ y, act: 'point', hunt: top, cost: C.point, pts: P, need: top.m.cr.need(y), pointOnly: C.pointOnly, p, byNow: 1 - miss });
        P += 1;
      }
    } else {
      const p = top.m.kind === 'table' ? oddsAt(top.h, who, P) : top.m.p;
      miss *= 1 - (p || 0);
      years.push({ y, act: 'chance', hunt: top, cost: C.apply, ifDraw: C.draw, p, pts: P, byNow: 1 - miss, earn: top.m.earn });
      if (top.m.earn) P += 1;
    }
  }
  return { C, years };
}

// ---- page ----
async function load() {
  const all = get('bgp-shortlist', []) || [];
  const sl = all.filter((x) => x.k === 'h'), units = all.filter((x) => x.k === 'u');
  const [fees] = await Promise.all([fetch('/data/fees.json').then((r) => r.ok ? r.json() : { states: {} }).catch(() => ({ states: {} }))]);
  const codes = [...new Set(sl.concat(units).map((x) => x.code))];
  const regs = Object.fromEntries(await Promise.all(codes.map((c) => fetch('/data/' + c + '-regs.json').then((r) => r.ok ? r.json() : null).catch(() => null).then((d) => [c, d]))));
  return { sl, units, fees, regs };
}

function draw(D) {
  const { sl, units, fees, regs } = D;
  const pts = points();
  const Y0 = Math.max(...Object.values(regs).filter(Boolean).map((r) => r.year), new Date().getFullYear()) + 1;
  const H = SET.years;
  const groups = [], missing = [];
  for (const code of [...new Set(sl.map((x) => x.code))]) {
    const R = regs[code];
    if (!R) continue;
    const st = code.slice(0, 2), sp = code.slice(3);
    const who = SET.home === st ? 'res' : 'nr';
    const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
    const hunts = sl.filter((x) => x.code === code).map((x) => {
      const id = norm(x.id);
      const key = Object.keys(R.hunts).find((k) => norm(R.hunts[k].num) === id) || Object.keys(R.hunts).find((k) => norm(k) === id);
      if (!key) { missing.push(x); return null; }
      return { key, h: R.hunts[key], m: model(st, R.hunts[key], who), item: x };
    }).filter(Boolean);
    // Washington keeps points separately for each hunt category (quality, buck, antlerless...): one pool per category
    const pools = st === 'wa' ? [...new Set(hunts.map((x) => x.h.category || ''))] : [null];
    for (const cat of pools) {
      const hs = cat == null ? hunts : hunts.filter((x) => (x.h.category || '') === cat);
      const pk = cat ? code + '|' + cat : code;
      if (hs.length) groups.push({ code, pk, cat, st, sp, who, R, hunts: hs, pts: pts[pk] ?? 0, hasPts: pts[pk] != null });
    }
  }
  const catShort = (c) => WA_CAT_NAME[c] || c;
  const gName = (g) => STATES[g.st] + ' ' + g.sp + (g.cat ? ' · ' + catShort(g.cat) : '');

  // settings: the state you're planning (the whole page follows it), resident or not, budget, years
  const listSt = [...new Set(sl.concat(units).map((x) => x.code.slice(0, 2)))];
  if (!STATES[SET.view]) SET.view = listSt[0] || SET.home || 'wa';
  const ST = SET.view, RES = SET.home === ST;
  const spOnList = (sp) => sl.concat(units).some((x) => x.code === ST + '-' + sp);
  if (SET.sp !== 'elk' && SET.sp !== 'deer') SET.sp = spOnList('elk') || !spOnList('deer') ? 'elk' : 'deer';
  const SP = SET.sp, CODE = ST + '-' + SP, SPN = SP === 'elk' ? 'Elk' : 'Deer';
  const spSeg = el('div', { class: 'ep-seg', role: 'group', 'aria-label': 'Species' }, ...[['elk', 'Elk'], ['deer', 'Deer']].map(([v, t]) => {
    const b = el('button', { type: 'button', class: SP === v ? 'on' : null, 'aria-pressed': String(SP === v), text: t + (spOnList(v) ? ' ★' : '') });
    b.addEventListener('click', () => { SET.sp = v; saveSet(); draw(D); });
    return b;
  }));
  const stSel = el('select', { class: 'dash-select', 'aria-label': 'State' },
    ...Object.entries(STATES).map(([k, n]) => el('option', { value: k, text: n + (listSt.includes(k) ? ' ★' : ''), selected: ST === k })));
  stSel.addEventListener('change', () => { SET.view = stSel.value; SET.sp = ''; saveSet(); draw(D); });
  const resSeg = el('div', { class: 'ep-seg', role: 'group', 'aria-label': 'You apply as' }, ...[[true, 'Resident'], [false, 'Nonresident']].map(([v, t]) => {
    const b = el('button', { type: 'button', class: RES === v ? 'on' : null, 'aria-pressed': String(RES === v), text: t });
    b.addEventListener('click', () => { if (v) SET.home = ST; else if (SET.home === ST) SET.home = ''; saveSet(); draw(D); });
    return b;
  }));
  const BUDGET = SET.budgets[ST] ?? null;
  const budget = el('input', { type: 'number', min: 0, step: 50, class: 'dash-select', value: BUDGET ?? '', placeholder: 'e.g. 1500', 'aria-label': 'Yearly budget for ' + STATES[ST] });
  budget.addEventListener('change', () => { if (budget.value === '') delete SET.budgets[ST]; else SET.budgets[ST] = Math.max(0, +budget.value); saveSet(); draw(D); });
  const yrs = el('div', { class: 'ep-seg', role: 'group', 'aria-label': 'Years to plan' }, ...[3, 5, 10].map((n) => {
    const b = el('button', { type: 'button', class: SET.years === n ? 'on' : null, 'aria-pressed': String(SET.years === n), text: n + ' years' });
    b.addEventListener('click', () => { SET.years = n; saveSet(); draw(D); });
    return b;
  }));
  const lab = (t, c) => el('label', {}, el('span', { class: 'ep-lbl', text: t }), c);
  // Hunt type (Washington's permit categories: quality, buck, antlerless...): pick one or more, like the priority bubbles
  const RC = regs[CODE];
  const catsHere = RC ? [...new Set(Object.values(RC.hunts).map((h) => h.category).filter(Boolean))]
    .sort((a, b) => (WA_CAT_ORDER.indexOf(a) + 1 || 99) - (WA_CAT_ORDER.indexOf(b) + 1 || 99)) : [];
  SET.cats = SET.cats || {};
  const CATSEL = (SET.cats[CODE] || []).filter((c) => catsHere.includes(c));
  const catOk = (c) => !CATSEL.length || !c || CATSEL.includes(c);
  const catBox = catsHere.length > 1 ? el('div', { class: 'ep-pri' }, el('span', { class: 'ep-pri-l', text: 'Hunt type (pick any; none picked shows all):' }), ...catsHere.map((c) => {
    const on = CATSEL.includes(c);
    const b = el('button', { type: 'button', class: on ? 'on' : null, 'aria-pressed': String(on), text: (on ? '✓ ' : '') + (WA_CAT_NAME[c] || c) });
    b.addEventListener('click', () => { const n = new Set(CATSEL); if (on) n.delete(c); else n.add(c); SET.cats[CODE] = catsHere.filter((x) => n.has(x)); saveSet(); draw(D); });
    return b;
  })) : null;
  const settings = el('div', { class: 'ep-controls' }, lab('State', stSel), lab('Species', spSeg), lab('You apply as', resSeg), catBox,
    el('details', { class: 'ep-planmore' }, el('summary', { text: 'Budget and years ahead' + (BUDGET != null ? ' · ' + usd(BUDGET) + '/yr' : '') + ' · ' + SET.years + ' years' }),
      el('div', { class: 'ep-controls' }, lab('Yearly budget in ' + STATES[ST] + ' ($)', budget), lab('Plan ahead', yrs))));
  const G = groups.filter((g) => g.code === CODE && catOk(g.cat));

  // Units on the shortlist: pick the draw hunt you'd apply for in each (the plan works from hunts)
  const slKey = (it) => it.code + '|' + it.k + '|' + it.id;
  const toggleHunt = (it) => {
    const a = get('bgp-shortlist', []) || [], i = a.findIndex((x) => slKey(x) === slKey(it));
    if (i >= 0) a.splice(i, 1); else a.push(it);
    put('bgp-shortlist', a);
    load().then(draw);
  };
  const picks = units.filter((u) => u.code === CODE).map((u) => {
    const R = regs[u.code];
    if (!R || !R.units || !R.units[u.id]) return null;
    const st = u.code.slice(0, 2), sp = u.code.slice(3), who = SET.home === st ? 'res' : 'nr';
    const hk = (R.units[u.id].hunts || []).filter((k) => R.hunts[k] && catOk(R.hunts[k].category));
    const name = STATES[st] + ' ' + sp + ', ' + (u.label || u.id);
    if (!hk.length && CATSEL.length) return el('div', { class: 'ep-unitpick' }, el('b', { text: name }), el('div', { class: 'ep-sub', text: 'None of the hunt types picked above in this unit.' }));
    if (!hk.length) return el('div', { class: 'ep-unitpick' }, el('b', { text: name }), el('div', { class: 'ep-sub', text: 'No draw hunts here: general tags are over the counter, so there\'s nothing to plan.' }));
    const odds = (h) => { const m = model(st, h, who); return m.kind === 'pref' ? null : m.kind === 'table' ? oddsAt(h, who, points()[u.code] ?? 0) : m.p; };
    const chips = hk.map((k) => R.hunts[k]).sort((a, b) => (odds(b) ?? -1) - (odds(a) ?? -1)).slice(0, 12).map((h) => {
      const it = { k: 'h', code: u.code, id: String(h.num), label: 'Hunt ' + h.num + ' ' + (h.name || ''), state: STATES[st], species: sp === 'elk' ? 'Elk' : 'Deer', path: '/' + SLUG[st] + '/' + sp + '/#h=d' };
      const on = sl.some((x) => slKey(x) === slKey(it));
      const cr = creep(h, who), o = odds(h);
      const b = el('button', { type: 'button', 'aria-pressed': String(on), text: (on ? '★ ' : '☆ ') + h.num + (h.name && h.name !== h.num ? ' · ' + h.name : '') + (cr ? ' · ' + fmt1(cr.now) + ' pts needed' : o != null ? ' · ' + pct(o) + ' odds' : '') });
      b.addEventListener('click', () => toggleHunt(it));
      return b;
    });
    return el('div', { class: 'ep-unitpick' }, el('b', { text: name }), el('div', { class: 'ep-sub', text: 'Tap the hunt you\'d apply for' + (hk.length > 12 ? ' (12 of ' + hk.length + ' shown; the rest are in the planner\'s draw view)' : '') + '.' }), el('div', { class: 'ep-chips' }, ...chips));
  }).filter(Boolean);
  const pickCard = picks.length ? el('section', { class: 'ep-card' }, el('h2', { text: 'Units on your shortlist' }),
    el('p', { class: 'ep-cap', text: 'Tap the hunt you\'d apply for in each unit.' }), ...picks) : null;

  // Points table: every state, species and (Washington) category, whether or not it's on your list yet
  const PTYPE = { pref: 'Preference points', bonus: 'Bonus points', points: 'Points', random: 'No points: random draw' };
  const onList = new Set(G.map((g) => g.pk));
  const ptRows = [];
  for (const st of [ST]) {
    const who = SET.home === st ? 'res' : 'nr', rule = RULES[st][who];

    for (const sp of [SP]) {
      const code = st + '-' + sp, Sp = sp[0].toUpperCase() + sp.slice(1);
      const cats = st === 'wa' ? WA_CATS.filter(([k]) => (sp === 'elk') === / Elk|Elk /.test(' ' + k + ' ') && catOk(k)) : [[null, null]];

      cats.forEach(([cat, name]) => {
        const pk = cat ? code + '|' + cat : code, cur = pts[pk];
        let cell;
        if (rule === 'random') cell = el('span', { class: 'ep-sub', text: 'No points' });
        else {
          cell = el('input', { type: 'number', min: 0, max: 40, step: 1, class: 'dash-select ep-ptsin', value: cur ?? '', placeholder: '0', 'aria-label': STATES[st] + ' ' + sp + (name ? ' ' + name : '') + ' points' });
          cell.addEventListener('change', () => { const v = cell.value === '' ? null : Math.max(0, Math.round(+cell.value)); setPoints(pk, isNaN(v) ? null : v); draw(D); });
        }
        ptRows.push(el('tr', { class: onList.has(pk) ? 'ep-ptson' : null },
          el('td', { class: 'l' }, name || Sp, onList.has(pk) ? el('span', { class: 'ep-ptstag', text: ' · on your plan' }) : ''),
          el('td', {}, cell)));
      });
    }
  }
  const rule0 = RULES[ST][RES ? 'res' : 'nr'];
  const ptsCard = el('section', { class: 'ep-card' }, el('h2', { text: 'Your ' + STATES[ST] + ' ' + SP + ' points' }),
    el('p', { class: 'ep-cap', text: rule0 === 'random' ? 'Random draw: no points to track.' : PTYPE[rule0] + ' you hold going into the ' + Y0 + ' draw' + (ST === 'wa' ? ', kept separately for each permit category' : '') + '.' }),
    el('table', { class: 'ep-ptstab', 'aria-label': 'Your ' + STATES[ST] + ' points' }, el('tbody', {}, ...ptRows)));

  // draw hunts on the list for other states or species: say where they are, one tap to switch
  const elsewhere = () => {
    const other = groups.filter((g) => g.code !== CODE).reduce((m, g) => m.set(g.code, (m.get(g.code) || 0) + g.hunts.length), new Map());
    if (!other.size) return null;
    return el('p', {}, el('b', { text: 'Draw hunts on your list: ' }), ...[...other].flatMap(([c, n], i) => {
      const b = el('button', { type: 'button', class: 'ep-linkbtn', text: STATES[c.slice(0, 2)] + ' ' + c.slice(3) + ' (' + n + ')' });
      b.addEventListener('click', () => { SET.view = c.slice(0, 2); SET.sp = c.slice(3); saveSet(); draw(D); window.scrollTo({ top: 0 }); });
      return [i ? ' · ' : null, b];
    }).filter(Boolean));
  };
  const missNote = () => missing.length ? el('p', { class: 'ep-flag', text: 'Not in this year\'s draw data (renumbered or dropped): ' + missing.map((x) => STATES[x.code.slice(0, 2)] + ' ' + x.code.slice(3) + ' hunt ' + x.id).join(', ') + '.' }) : null;
  if (!G.length) {
    box.replaceChildren(...[settings, pickCard, ptsCard].filter(Boolean), el('section', { class: 'ep-card' }, el('h2', { text: picks.length ? 'Pick a hunt above to start' : 'No ' + STATES[ST] + ' ' + SP + ' draw hunts on your list' }),
      el('p', {}, 'Tap ☆ Add next to a hunt in the ', el('a', { href: '/' + SLUG[ST] + '/' + SP + '/#h=d', text: STATES[ST] + ' ' + SP + ' draw view' }), ', then come back.' + (listSt.length ? ' ★ marks what\'s on your list.' : '')),
      elsewhere(), missNote()));
    return;
  }

  // points
  const sims = G.map((g) => ({ g, ...simulate(g, fees, Y0, H) }));
  const yearRows = [];
  for (let k = 0; k < H; k++) {
    const y = Y0 + k, lines = [];
    let tot = 0, worst = 0;
    for (const { g, years } of sims) {
      const r = years[k];
      if (!r || r.act === 'done') continue;
      const name = gName(g);
      const hn = r.hunt ? 'Hunt ' + r.hunt.h.num + (r.hunt.h.name && r.hunt.h.name !== r.hunt.h.num ? ' ' + r.hunt.h.name : '') : '';
      let txt, cls = null;
      if (r.act === 'draw') { txt = 'Likely draw: ' + hn + ' (' + fmt1(r.pts) + ' pts, ~' + fmt1(r.need) + ' needed; points reset)'; cls = 'ep-good'; }
      else if (r.act === 'point') txt = (r.pointOnly ? 'Buy a point' : 'Apply to build a point') + ' toward ' + hn + ': ' + fmt1(r.pts) + ' → ' + fmt1(r.pts + 1) + ' pts (~' + fmt1(r.need) + ' needed)' + (r.p >= 0.005 ? ' · ' + pct(r.p) + ' random-draw chance' : '');
      else txt = hn + ': ' + pct(r.p) + ' this year' + (r.hunt.m.kind === 'table' ? ' at ' + r.pts + ' pts' : '') + ' · ' + pct(r.byNow) + ' drawn by now';
      const cost = r.cost;
      tot += cost;
      worst += r.act === 'chance' ? r.ifDraw : cost;
      lines.push(el('li', { class: cls }, g.cat ? el('b', { text: catShort(g.cat) + ': ' }) : null, txt, el('span', { class: 'ep-plancost', text: ' · ' + usd(cost) + (r.act === 'chance' ? ' (' + usd(r.ifDraw) + ' if drawn)' : '') })));
    }
    const over = BUDGET != null && tot > BUDGET, risk = BUDGET != null && !over && worst > BUDGET;
    yearRows.push(el('div', { class: 'ep-planyr' + (over ? ' ep-over' : '') },
      el('div', { class: 'ep-planhd' }, el('b', { text: String(y) }), el('span', { text: usd(tot) + (worst > tot ? ' · up to ' + usd(worst) + ' if you draw' : '') + (over ? ' · over your ' + usd(BUDGET) + ' budget' : '') }),
        risk ? el('span', { class: 'ep-planrisk', text: 'A lucky draw would put you over budget' }) : null),
      el('ul', {}, ...lines)));
  }
  const tl = el('section', { class: 'ep-card' }, el('h2', { text: 'Year by year' }),
    ...yearRows);

  // hunt summary
  const rows = sims.flatMap(({ g, years, C }) => g.hunts.map((x) => {
    const m = x.m, dy = years.find((r) => r.act === 'draw' && r.hunt.key === x.key);
    const last = years.filter((r) => r.hunt && r.hunt.key === x.key && r.act === 'chance').pop();
    const needTxt = m.kind === 'pref' ? fmt1(m.cr.now) + (m.cr.n >= 3 ? (m.cr.slope >= 0.15 ? ' (+' + fmt1(m.cr.slope) + '/yr)' : m.cr.slope <= -0.15 ? ' (' + fmt1(m.cr.slope) + '/yr)' : ' (steady)') : '') : '—';
    const outlook = m.kind === 'pref'
      ? (dy ? 'Likely ' + dy.y : (() => { for (let k = 0; k < 40; k++) if (g.pts + k >= m.cr.need(Y0 + k)) return 'Likely ' + (Y0 + k); return 'Not at this pace'; })())
        + (m.rnd >= 0.005 ? ' (' + pct(m.rnd) + '/yr random chance ' + (C && C.pointOnly ? 'in years you apply, not just buy a point)' : 'before then)') : '')
      : last ? pct(last.byNow) + ' chance by ' + last.y : 'Behind your top choice';
    return el('tr', {},
      el('td', { class: 'l' }, el('a', { href: x.item.path || ('/' + SLUG[g.st] + '/' + g.sp + '/#h=d'), text: x.h.num }), el('div', { class: 'ep-sub', text: x.h.name || '' })),
      ST === 'wa' ? el('td', { class: 'l', text: g.cat ? catShort(g.cat) : '—' }) : null,
      el('td', { class: 'l', text: m.kind === 'pref' ? 'Preference points' : RULES[g.st][g.who] === 'bonus' ? 'Bonus points (weighted)' : RULES[g.st][g.who] === 'points' ? 'Points (weighted)' : 'Random' }),
      el('td', { text: needTxt, title: m.kind === 'pref' ? m.cr.s.map(([y, v]) => y + ': ' + v).join(', ') : null }),
      el('td', { text: avgDrawn(x.h, g.who) == null ? '—' : fmt1(avgDrawn(x.h, g.who)) }),
      el('td', { text: RULES[g.st][g.who] === 'random' ? '—' : String(g.pts) }),
      el('td', {}, el('b', { text: outlook })));
  }));
  const sum = el('section', { class: 'ep-card' }, el('h2', { text: 'Your hunts' }),
    el('div', { class: 'ep-tablewrap' }, el('table', { 'aria-label': 'Your shortlisted draw hunts' },
      el('thead', {}, el('tr', {}, ...['Hunt', ...(ST === 'wa' ? ['Category'] : []), 'Draw', 'Points needed now', 'Avg points of those who drew', 'Your points', 'Outlook'].map((t, i, a) => el('th', { class: i < a.indexOf('Draw') + 1 ? 'l' : null, text: t })))),
      el('tbody', {}, ...rows))));

  const notes = el('details', {}, el('summary', { text: 'How the plan is worked out, and what it can\'t know' }), el('ul', {},
    el('li', {}, el('b', { text: 'Preference points (Oregon, Wyoming nonresidents): ' }), 'points needed is the lowest point level where at least half the applicants drew by points, in each year on record (Wyoming 2021–2026, Oregon 2024–2026). The trend line through those years projects the points needed each year ahead. If points needed climb a point a year or faster, you never catch up by waiting.'),
    el('li', {}, el('b', { text: 'Weighted and random draws (Montana, Washington, Idaho, Wyoming residents): ' }), 'there\'s no cutoff, so the plan uses the share of applicants at your points who drew in the latest draw where the agency reports it by points (Montana, Washington deer), or the overall odds for residents or nonresidents (Washington elk, Idaho, Wyoming residents), and adds up the chance you\'ve drawn by each year. Montana and Washington square your points, so odds rise as points build; the plan holds each level\'s odds at the latest year\'s. WDFW doesn\'t report elk results by points, so for Washington elk the plan\'s odds don\'t rise with your points and run low once you hold several.'),
    el('li', {}, el('b', { text: 'Costs: ' }), 'from the fee list on each planner (current prices, not inflated). "Build a point" uses the point-only fee where the state sells one (Wyoming nonresidents), otherwise what you pay to apply. Draw years add the license and tag.'),
    el('li', {}, el('b', { text: 'Random quarter (Oregon, Wyoming nonresidents): ' }), 'both states draw a quarter of the tags at random from everyone who applied. Years where you\'re still building points show that chance: the share of applicants below the cutoff who drew last time.'),
    el('li', {}, el('b', { text: 'Not counted: ' }), 'second-choice draws, party applications, landowner tags, special (higher fee) Wyoming licenses, and rule changes.')));
  const also = elsewhere(), miss = missNote();
  if (also || miss) sum.append(...[also, miss].filter(Boolean));
  box.replaceChildren(...[settings, pickCard, ptsCard, tl, sum, notes].filter(Boolean));
}

load().then(draw).catch((e) => { box.replaceChildren(el('p', { class: 'ep-flag', text: 'Couldn\'t load the plan: ' + e.message })); });
window.addEventListener('bgp-synced', () => load().then(draw));
}
