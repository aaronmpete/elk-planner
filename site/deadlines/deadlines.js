// Application deadlines for every state on the site, from /data/deadlines.json (edited by hand),
// with a state filter and a calendar (.ics) download.
{
const box = document.getElementById('dl');
const el = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids) if (c != null) e.append(c);
  return e;
};
const STATES = { id: 'Idaho', mt: 'Montana', or: 'Oregon', wa: 'Washington', wy: 'Wyoming' };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return { y, m, d, t: MON[m - 1] + ' ' + d }; };
const range = (a, b) => {
  if (!a) return day(b).t + ', ' + day(b).y;
  const x = day(a), y = day(b);
  return (x.m === y.m && x.y === y.y ? x.t + '–' + y.d : x.t + ' – ' + y.t) + ', ' + y.y;
};
const todayIso = () => { const t = new Date(); return new Date(t.getTime() - t.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const daysLeft = (iso) => Math.round((new Date(iso + 'T12:00:00') - new Date(todayIso() + 'T12:00:00')) / 86400000);
let pick = (() => { try { return new URLSearchParams(location.hash.slice(1)).get('s') || ''; } catch (e) { return ''; } })();
if (!STATES[pick]) pick = '';

function ics(items) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const d8 = (iso) => iso.replace(/-/g, '');
  const next = (iso) => { const t = new Date(iso + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10).replace(/-/g, ''); };
  const esc = (t) => String(t).replace(/\\/g, '\\\\').replace(/[,;]/g, (c) => '\\' + c).replace(/\n/g, '\\n');
  const ev = [];
  items.forEach((x, i) => {
    const desc = esc((x.confirmed ? '' : 'EXPECTED dates, confirm with the agency. ') + (x.after || '') + ' ' + x.url);
    if (x.opens && x.opens >= todayIso()) ev.push(['BEGIN:VEVENT', 'UID:bgp-' + d8(x.opens) + '-open-' + x.state + i + '@biggameplanner.com', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + d8(x.opens), 'DTEND;VALUE=DATE:' + next(x.opens), 'SUMMARY:' + esc('Opens: ' + x.what), 'DESCRIPTION:' + desc, 'END:VEVENT'].join('\r\n'));
    ev.push(['BEGIN:VEVENT', 'UID:bgp-' + d8(x.closes) + '-close-' + x.state + i + '@biggameplanner.com', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + d8(x.closes), 'DTEND;VALUE=DATE:' + next(x.closes), 'SUMMARY:' + esc('Deadline: ' + x.what), 'DESCRIPTION:' + desc,
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc('Deadline in 3 days: ' + x.what), 'TRIGGER:-P3D', 'END:VALARM', 'END:VEVENT'].join('\r\n'));
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Big Game Planner//Deadlines//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Hunting application deadlines', ...ev, 'END:VCALENDAR'].join('\r\n') + '\r\n';
}
function saveFile(name, text, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

let DATA = null;
function draw() {
  const today = todayIso();
  const all = DATA.items.filter((x) => x.closes >= today).sort((a, b) => a.closes.localeCompare(b.closes));
  const items = all.filter((x) => !pick || x.state === pick);
  const seg = el('span', { class: 'ep-seg', role: 'group', 'aria-label': 'State' });
  [['', 'All states'], ...Object.entries(STATES).filter(([k]) => all.some((x) => x.state === k))].forEach(([k, t]) => {
    const b = el('button', { type: 'button', class: k === pick ? 'on' : null, 'aria-pressed': String(k === pick), text: t });
    b.addEventListener('click', () => { pick = k; try { history.replaceState(null, '', k ? '#s=' + k : location.pathname); } catch (e) { /* ignore */ } draw(); });
    seg.append(b);
  });
  const rows = items.map((x) => {
    const open = x.opens && x.opens <= today;
    const left = daysLeft(x.closes);
    const status = open ? (left === 0 ? 'Closes today' : 'Open now: ' + left + ' day' + (left === 1 ? '' : 's') + ' left')
      : x.opens ? 'Opens in ' + daysLeft(x.opens) + ' day' + (daysLeft(x.opens) === 1 ? '' : 's') : left + ' days to the deadline';
    return el('li', { class: open ? 'ep-dl-open' : null },
      el('div', { class: 'ep-dl-when' }, el('b', { text: x.opens ? range(x.opens, x.closes) : 'Deadline ' + range(null, x.closes) }),
        el('span', { class: open ? 'ep-open-now' : 'ep-sub', text: ' · ' + status })),
      el('div', { class: 'ep-dl-what' }, el('span', { class: 'ep-dl-st', text: STATES[x.state] || x.state.toUpperCase() }), ' ', x.what + '.'),
      el('div', { class: 'ep-sub' }, x.confirmed ? null : el('b', { text: 'Expected dates. ' }), x.after ? x.after + ' ' : null,
        el('a', { href: x.url, target: '_blank', rel: 'noopener', text: 'Agency details' })));
  });
  const cal = el('button', { type: 'button', class: 'ep-colbtn', text: 'Add ' + (pick ? STATES[pick] + '\'s' : 'all') + ' deadlines to my calendar (.ics)' });
  cal.addEventListener('click', () => saveFile('hunting-deadlines' + (pick ? '-' + pick : '') + '.ics', ics(items), 'text/calendar'));
  box.replaceChildren(
    el('div', { class: 'ep-controls ep-rtabs' }, seg),
    el('section', { class: 'ep-card' },
      items.length ? el('ul', { class: 'ep-deadlines ep-dl-list' }, ...rows) : el('p', { text: 'No upcoming deadlines on file.' }),
      el('p', { class: 'ep-dlrow' }, cal),
      el('p', { class: 'ep-cap', text: 'The calendar file works with Apple, Google and Outlook calendars, with a reminder 3 days before each deadline. Dates marked expected are based on past years: the agencies set them in their regulations each year, so check before you count on them. Last updated ' + DATA.updated + '.' })));
}
fetch('/data/deadlines.json').then((r) => r.ok ? r.json() : Promise.reject(r.status)).then((d) => { DATA = d; draw(); })
  .catch(() => { box.replaceChildren(el('p', { text: 'Couldn\'t load the deadlines. Try again in a moment.' })); });
}
