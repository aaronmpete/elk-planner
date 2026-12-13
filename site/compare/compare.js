// Shortlist comparison: every unit and draw hunt starred on the planner pages, side by side,
// plus the application deadlines that apply and a calendar file for them.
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
  const w = C.weapons.find((x) => WCLASS[x.key] === wclass);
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

function ics(items) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const d8 = (iso) => iso.replace(/-/g, '');
  const next = (iso) => { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10).replace(/-/g, ''); };
  const esc = (t) => String(t).replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const ev = [];
  items.forEach((x, i) => {
    const desc = esc((x.confirmed ? '' : 'EXPECTED dates, confirm with the agency. ') + (x.after || '') + ' ' + x.url);
    if (x.opens) ev.push(['BEGIN:VEVENT', 'UID:bgp-' + d8(x.opens) + '-open-' + i + '@biggameplanner.com', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + d8(x.opens), 'DTEND;VALUE=DATE:' + next(x.opens), 'SUMMARY:' + esc('Opens: ' + x.what), 'DESCRIPTION:' + desc, 'END:VEVENT'].join('\r\n'));
    ev.push(['BEGIN:VEVENT', 'UID:bgp-' + d8(x.closes) + '-close-' + i + '@biggameplanner.com', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + d8(x.closes), 'DTEND;VALUE=DATE:' + next(x.closes), 'SUMMARY:' + esc('Deadline: ' + x.what), 'DESCRIPTION:' + desc,
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc('Deadline in 3 days: ' + x.what), 'TRIGGER:-P3D', 'END:VALARM', 'END:VEVENT'].join('\r\n'));
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Big Game Planner//Deadlines//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Hunting application deadlines', ...ev, 'END:VCALENDAR'].join('\r\n') + '\r\n';
}
function saveFile(name, text, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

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
      el('p', {}, el('a', { href: '/', text: 'Pick a state and species' }))), deadlinesCard([]));
    return;
  }
  box.replaceChildren(...head, el('p', { class: 'ep-loading', text: 'Loading…' }));
  const codes = [...new Set(list.map((x) => x.code))];
  const data = Object.fromEntries(await Promise.all(codes.map(async (c) => [c, await loadCode(c)])));
  const units = list.filter((x) => x.k === 'u'), hunts = list.filter((x) => x.k === 'h');
  const remove = (it) => {
    const b = el('button', { type: 'button', class: 'ep-star sm', 'aria-pressed': 'true', title: 'Remove from shortlist', 'aria-label': 'Remove ' + it.label + ' from shortlist', text: '★' });
    b.addEventListener('click', () => { if (shared) shared = shared.filter((x) => slKey(x) !== slKey(it)); else slSet(slGet().filter((x) => slKey(x) !== slKey(it))); draw(); });
    return b;
  };
  const out = [...head];

  if (units.length) {
    const wseg = el('span', { class: 'ep-seg', role: 'group', 'aria-label': 'Weapon' });
    Object.entries(WNAME).forEach(([k, t]) => {
      const b = el('button', { type: 'button', class: k === weapon ? 'on' : null, 'aria-pressed': String(k === weapon), text: t });
      b.addEventListener('click', () => { weapon = k; draw(); });
      wseg.append(b);
    });
    const cols = ['', 'Unit', 'Success', 'Males per hunter', 'Trophy per hunter', 'Hunters/yr', 'Hunters per sq mi', 'Public land', 'Migration habitat', 'General seasons', 'Tag'];
    const tb = el('tbody');
    units.forEach((it) => {
      const D = data[it.code] || {}, d = D.d;
      if (!d) { tb.append(el('tr', {}, el('td', {}, remove(it)), el('td', { class: 'l', colspan: cols.length - 1, text: it.label + ' (data not available)' }))); return; }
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
        el('td', { class: 'l', text: tag || '—' })));
    });
    out.push(el('section', { class: 'ep-card' }, el('h2', { text: 'Units' }),
      el('div', { class: 'ep-controls ep-rtabs' }, wseg),
      el('p', { class: 'ep-cap', text: 'Five-season averages for the weapon picked (rifle means any-weapon seasons in Idaho and modern firearm in Washington). Trophy per hunter counts 6+ point bulls for elk and 4+ point bucks for deer. General seasons lists the unit-wide seasons open to all hunters; open a unit for area seasons and restrictions.' }),
      el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' }, el('thead', {}, el('tr', {}, ...cols.map((t, i) => el('th', { class: i <= 1 || i >= 9 ? 'l' : null, text: t })))), tb))));
  }

  if (hunts.length) {
    const cols = ['', 'Hunt', 'Units', 'Dates', 'Legal', 'Permits', 'Draw odds', 'Success', 'Odds × success'];
    const tb = el('tbody');
    hunts.forEach((it) => {
      const D = data[it.code] || {}, R = D.regs, h = R && R.hunts ? R.hunts[it.id] : null;
      if (!h) { tb.append(el('tr', {}, el('td', {}, remove(it)), el('td', { class: 'l', colspan: cols.length - 1, text: it.label + ' is not in this year\'s hunt list' }))); return; }
      const odds = h.draw && h.draw.odds != null ? h.draw.odds : h.last && h.last.odds != null ? h.last.odds : null;
      const succ = h.last && h.last.success != null ? h.last.success : null;
      const nr = h.draw && h.draw.nrApps ? Math.min(1, (h.draw.nrDrew || 0) / h.draw.nrApps) : null;
      tb.append(el('tr', {},
        el('td', {}, remove(it)),
        el('td', { class: 'l' }, h.url ? el('a', { href: h.url, target: '_blank', rel: 'noopener', text: 'Hunt ' + h.num }) : el('a', { href: it.path, text: 'Hunt ' + h.num }), ' ', el('b', { text: h.name }),
          el('div', { class: 'ep-sub', text: it.state + ' ' + it.species.toLowerCase() + ' · ' + (h.method || '') + (h.category ? ' · ' + h.category : '') })),
        el('td', { class: 'l', text: h.units.length > 8 ? h.units.slice(0, 8).join(', ') + ' +' + (h.units.length - 8) : h.units.join(', ') }),
        el('td', { class: 'l', text: h.dates.map((x) => range(x[0], x[1])).join('; ') }),
        el('td', { class: 'l', text: (h.legal || '—') + (h.who && !/open to all/i.test(h.who) ? ' · ' + h.who : '') }),
        el('td', { text: h.permits != null ? comma(h.permits) : '—' }),
        el('td', {}, el('b', { text: oneIn(odds) }), el('div', { class: 'ep-sub', text: h.draw ? R.year + ' draw' + (nr != null ? ' · NR ' + oneIn(nr) : '') : h.last ? h.last.year + ' permits ÷ applications' : '' })),
        el('td', {}, pct(succ), h.last && h.last.p4 != null ? el('div', { class: 'ep-sub', text: pct(h.last.p4) + ' of bucks 4+ pt' }) : null),
        el('td', { text: odds != null && succ != null ? pct(odds * succ, '.1%') : '—' })));
    });
    out.push(el('section', { class: 'ep-card' }, el('h2', { text: 'Draw hunts' }),
      el('p', { class: 'ep-cap', text: 'Washington odds are last season\'s permits ÷ applications for the same hunt; the draw is weighted by your points (points squared), so your own odds can be well above or below that. Idaho odds are first-choice applicants who drew in the current year\'s draw. Success is last season\'s.' }),
      el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' }, el('thead', {}, el('tr', {}, ...cols.map((t, i) => el('th', { class: i <= 4 ? 'l' : null, text: t })))), tb))));
  }

  const share = el('button', { type: 'button', class: 'ep-colbtn', text: 'Copy a link to this list' });
  share.addEventListener('click', async () => {
    const url = location.origin + '/compare/#l=' + btoa(unescape(encodeURIComponent(JSON.stringify(list))));
    try { await navigator.clipboard.writeText(url); share.textContent = 'Link copied'; } catch (e) { prompt('Copy this link:', url); }
  });
  const clear = el('button', { type: 'button', class: 'ep-colbtn', text: 'Clear the list' });
  clear.addEventListener('click', () => { if (shared) { shared = null; history.replaceState(null, '', location.pathname); } else if (confirm('Remove everything from your shortlist?')) slSet([]); draw(); });
  out.push(el('p', { class: 'ep-dlrow' }, share, ' ', clear));
  out.push(deadlinesCard(codes));
  box.replaceChildren(...out);
}

let DL = null;
function deadlinesCard(codes) {
  const card = el('section', { class: 'ep-card' }, el('h2', { text: 'Application deadlines' }), el('p', { class: 'ep-cap', text: 'Loading…' }));
  (DL || (DL = getJson('/data/deadlines.json'))).then((d) => {
    if (!d) { card.lastChild.textContent = 'Couldn\'t load the deadlines.'; return; }
    const states = new Set(codes.map((c) => c.slice(0, 2)));
    const today = new Date().toISOString().slice(0, 10);
    const items = d.items.filter((x) => (!states.size || states.has(x.state)) && x.closes >= today).sort((a, b) => a.closes.localeCompare(b.closes));
    const ul = el('ul', { class: 'ep-deadlines' }, ...items.map((x) => el('li', {},
      el('b', { text: (x.opens && x.opens > today ? range(x.opens, x.closes) : 'Deadline ' + range(x.closes)) + ': ' }), x.what + '. ',
      x.opens && x.opens <= today ? el('span', { class: 'ep-open-now', text: 'Open now. ' }) : null,
      x.confirmed ? null : el('span', { class: 'ep-sub', text: 'Expected dates. ' }), x.after ? x.after + ' ' : null,
      el('a', { href: x.url, target: '_blank', rel: 'noopener', text: 'Details' }))));
    const cal = el('button', { type: 'button', class: 'ep-colbtn', text: 'Add these to my calendar (.ics)' });
    cal.addEventListener('click', () => saveFile('hunting-deadlines.ics', ics(items), 'text/calendar'));
    card.replaceChildren(el('h2', { text: 'Application deadlines' + (states.size ? ' for ' + [...states].map((s) => ({ wa: 'Washington', id: 'Idaho', mt: 'Montana', or: 'Oregon' })[s] || s.toUpperCase()).join(' and ') : '') }),
      items.length ? ul : el('p', { text: 'No upcoming deadlines on file.' }),
      el('p', { class: 'ep-sub' }, el('a', { href: '/deadlines/', text: 'All states\' deadlines' })),
      el('p', { class: 'ep-dlrow' }, cal, el('span', { class: 'ep-sub', text: ' Works with Apple, Google and Outlook calendars. Each deadline has a reminder 3 days before. Dates marked expected are based on past years: check the agency before you count on them.' })));
  });
  return card;
}

draw();
window.addEventListener('storage', (e) => { if (e.key === SL_KEY && !shared) draw(); });
window.addEventListener('hashchange', () => location.reload());
}
