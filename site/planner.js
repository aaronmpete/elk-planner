// Elk planner: one front end for every state.
// The page's <div class="ep" data-state="wa"> names the state; its data comes from data/<state>.json,
// built by pipeline/build.py. Nothing in this file is specific to one state: labels, weapons,
// tag rules (draw odds vs. OTC tag areas) and notes all come from the file's config.
{
const root = document.querySelector('.ep');
const code = root.getAttribute('data-state');
const dataUrl = root.getAttribute('data-src') || ('../data/' + code + '.json');
const status = root.querySelector('.ep-loading');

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

// ---------- shortlist: units and draw hunts starred on this device, compared on /compare/ ----------
const SL_KEY = 'bgp-shortlist';
const slGet = () => { try { const a = JSON.parse(localStorage.getItem(SL_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const slKey = (it) => it.code + '|' + it.k + '|' + it.id;
const slSet = (a) => { try { localStorage.setItem(SL_KEY, JSON.stringify(a)); } catch (e) { /* storage may be off */ } document.querySelectorAll('.ep-slcount').forEach((x) => { x.textContent = a.length; }); };
const slHas = (it) => slGet().some((x) => slKey(x) === slKey(it));
const slToggle = (it) => { const a = slGet(), i = a.findIndex((x) => slKey(x) === slKey(it)); if (i >= 0) a.splice(i, 1); else a.push(it); slSet(a); return i < 0; };
const starBtn = (it, small) => {
  const b = el('button', { type: 'button', class: 'ep-star' + (small ? ' sm' : '') });
  const paint = () => {
    const on = slHas(it);
    if (small) b.replaceChildren(on ? '★' : '☆', el('span', { class: 'ep-starw', text: on ? ' Saved' : ' Add' }));   // the word hides in tight spots
    else b.textContent = on ? '★ On your shortlist' : '☆ Add to shortlist';
    b.setAttribute('aria-pressed', String(on));
    b.title = on ? 'Remove ' + it.label + ' from your shortlist' : 'Add ' + it.label + ' to your shortlist';
    b.setAttribute('aria-label', b.title);
  };
  paint();
  b.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); slToggle(it); paint(); });
  return b;
};
const slLink = () => el('span', { class: 'ep-navlinks' }, el('a', { href: '/compare/', class: 'ep-sllink' }, '★ Shortlist (', el('span', { class: 'ep-slcount', text: String(slGet().length) }), ')'),
  el('a', { href: '/deadlines/', class: 'ep-sllink' }, '📅 Deadlines'));
window.addEventListener('storage', (e) => { if (e.key === SL_KEY) slSet(slGet()); });

// ---------- downloads ----------
function saveFile(name, text, type) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const xmlEsc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const polysOf = (g) => !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
function kmlOf(name, geom) {
  const ring = (r) => r.map((p) => p[0] + ',' + p[1] + ',0').join(' ');
  const polys = polysOf(geom).map((p) => '<Polygon><outerBoundaryIs><LinearRing><coordinates>' + ring(p[0]) + '</coordinates></LinearRing></outerBoundaryIs>'
    + p.slice(1).map((h) => '<innerBoundaryIs><LinearRing><coordinates>' + ring(h) + '</coordinates></LinearRing></innerBoundaryIs>').join('') + '</Polygon>').join('');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>' + xmlEsc(name) + '</name>'
    + '<Style id="u"><LineStyle><color>ff0c59e8</color><width>3</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>'
    + '<Placemark><name>' + xmlEsc(name) + '</name><styleUrl>#u</styleUrl><MultiGeometry>' + polys + '</MultiGeometry></Placemark></Document></kml>\n';
}
function gpxOf(name, geom) {
  const segs = polysOf(geom).map((p) => '<trkseg>' + p[0].map((q) => '<trkpt lat="' + q[1] + '" lon="' + q[0] + '"/>').join('') + '</trkseg>').join('');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Big Game Planner" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>' + xmlEsc(name) + '</name>' + segs + '</trk></gpx>\n';
}

const load = async () => {
  const res = await fetch(dataUrl);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const total = +res.headers.get('Content-Length') || 0;
  if (!res.body || !res.body.getReader) return res.json();
  const reader = res.body.getReader(), parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (status) status.textContent = 'Loading harvest data… ' + Math.round(got / 1024) + (total ? ' of ' + Math.round(total / 1024) : '') + ' KB';
  }
  const all = new Uint8Array(got); let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; }
  return JSON.parse(new TextDecoder().decode(all));
};

// USGS migration herds for this planner (pipeline/migration.py). Optional: the planner works without it.
const migUrl = dataUrl.replace('.json', '-migration.json');
const loadMig = () => fetch(migUrl).then((r) => r.ok ? r.json() : null).catch(() => null);
const AREAKEY = /^wy-/.test(code) ? code : code.slice(0, 2);   // Wyoming's elk and deer hunt areas are different maps
const landUrl = '/data/land-' + AREAKEY + '.json';
const loadLand = () => fetch(landUrl).then((r) => r.ok ? r.json() : null).catch(() => null);
const loadRec = () => fetch('/data/records-' + code.slice(0, 2) + '.json').then((r) => r.ok ? r.json() : null).catch(() => null);
// Wildfire history by unit (pipeline/fire.py). Optional, like the others.
const loadWater = () => fetch('/data/water-' + AREAKEY + '.json').then((r) => r.ok ? r.json() : null).catch(() => null);
const loadRange = () => fetch('/data/range-' + code + '.json').then((r) => r.ok ? r.json() : null).catch(() => null);
const loadSnow = () => fetch('/data/snow-' + code + '.json').then((r) => r.ok ? r.json() : null).catch(() => null);
const loadFire = () => fetch('/data/fire-' + AREAKEY + '.json').then((r) => r.ok ? r.json() : null).catch(() => null);
// License and tag fees by state (site/data/fees.json, edited by hand). Optional.
const loadFees = () => fetch('/data/fees.json').then((r) => r.ok ? r.json() : null).catch(() => null);
Promise.all([load(), loadMig(), loadLand(), loadRec(), loadFire(), loadFees(), loadSnow(), loadRange(), loadWater()]).then(([S, M, LND, REC, FI, FE, SN, RG, WA]) => { S.range = RG; S.water = WA; S.mig = M; S.land = LND; S.rec = REC; S.fire = FI; S.fees = FE; S.snow = SN; start(S); }).catch((e) => {
  console.error(e);
  if (status) { status.textContent = 'Couldn’t load the harvest data. Reload the page to try again.'; status.classList.add('ep-err'); }
});

function start(S) {
  const C = S.config;
  const U = C.unitWord, Us = C.unitsWord, Z = C.zoneWord, Zs = C.zonesWord;
  const DRAW = C.tagMode === 'draw';
  const NOTAG = C.tagMode === 'none';   // no tag picker (e.g. statewide deer tags)
  const ZONES = S.zones && S.zones.length > 0;
  const EXTRA = (C.extraCols || []).filter((x) => S.harvest.cols.includes(x.src));
  const ODDS = () => DRAW && EP.res !== 'r';   // draw odds apply (nonresidents in a draw state)
  const RES = () => DRAW && EP.res === 'r';    // residents buying OTC in a draw state
  const cappedFor = (capped, t) => capped === 'Yes' || (capped === 'B tag only' && t === 'B');
  const resTag = (r, t) => r['draw_' + t] == null ? 'No ' + t + ' tag' : cappedFor(r.capped, t) ? 'OTC, capped' : 'OTC';
  const LAST = C.lastYear, FIRST = C.firstYear;
  const W_YEARS = { '1': [LAST], '5': d3.range(LAST - 4, LAST + 1), '10': d3.range(LAST - 9, LAST + 1), '20': d3.range(LAST - 19, LAST + 1) };
  // Windows longer than the data on hand would just repeat the shorter one (Wyoming's reports start in 2020).
  const WINOPTS = [['1', LAST + ' only'], ['5', '5 years'], ['10', '10 years'], ['20', '20 years']].filter(([k]) => LAST - C.firstYear + 1 >= 10 || +k <= 5);
  const W_SHORT = { '1': String(LAST), '5': (LAST - 4) + '–' + LAST, '10': (LAST - 9) + '–' + LAST, '20': (LAST - 19) + '–' + LAST };
  const MNAME = Object.fromEntries(C.weapons.map((w) => [w.key, w.name]));
  // State land (pipeline/land.py): public land becomes federal + state, with both kept for the columns.
  const LAND = S.land && S.land.units ? S.land : null;
  if (LAND) S.units.forEach((u) => {
    const l = LAND.units[u.unit];
    u.fedShare = u.publicShare;
    if (!l) return;
    u.publicShare = l.all; u.stateShare = l.state; u.trustShare = l.trust; u.wildShare = l.wildlife;
    if (l.ay) u.accessYes = l.ay;
  });
  const AG = { Idaho: { trust: 'Idaho Department of Lands endowment land', fw: 'IDFG' }, Washington: { trust: 'Washington DNR land', fw: 'WDFW' }, Montana: { trust: 'Montana DNRC trust land', fw: 'FWP' }, Oregon: { trust: 'Oregon Department of State Lands land', fw: 'ODFW' }, Wyoming: { trust: 'Wyoming state trust land', fw: 'WGFD' } }[C.name] || { trust: 'state trust land', fw: 'state wildlife agency' };
  if (LAND) C.notes = C.notes.map(([b, t]) => b === 'Public land' ? [b, 'is the share of each ' + C.unitWord + ' that is federal land open to hunting (Forest Service, BLM, Bureau of Reclamation, Fish and Wildlife Service; Esri USA Federal Lands) or state land: state trust land (' + AG.trust + ') and ' + AG.fw + ' land, ' + (C.name === 'Montana' ? 'from BLM\'s Surface Management Agency layer (all state land) and the USGS Protected Areas Database (FWP land).' : 'from the USGS Protected Areas Database (PAD-US 4.1), leaving out land it marks closed to the public and state parks.') + ' Overlaps count once. The Federal land and State land columns split it. Some public parcels have no legal access, and some state land has its own rules or closures.'] : [b, t]);
  const unitInfo = new Map(S.units.map((u) => [u.unit, u]));
  // Record-book counties (pipeline/records.py) and the top 10% of units for trophy share over 10 seasons,
  // all weapons pooled, among units with at least 30 antlered animals measured.
  const RECU = (S.rec && S.rec.species && S.rec.species[(C.species || {}).key || 'elk']) || {};
  const FIRE = S.fire && S.fire.units ? S.fire : null;
  const fireOf = (u) => FIRE ? FIRE.units[u] || { fresh: 0, forage: 0, older: 0, burned10: 0, fires: [], nFires: 0 } : null;
  const FB = FIRE ? FIRE.bands : null;
  // Snow on the ground (NOAA SNODAS): weekly from Sep 1, per unit; per general season and draw hunt where dates are known.
  // Water: springs and seeps (USGS NHD) and places named a wallow (USGS GNIS), per unit
  const WATER = S.water && S.water.units && Object.keys(S.water.units).length ? S.water : null;
  const waterOf = (u) => (WATER && WATER.units[u]) || { springs: 0, wallows: 0, perSqMi: 0 };
  // Seasonal ranges mapped by the state agency: share of each unit by class (fall, winter, crucial winter, yearlong).
  const RANGE = S.range && S.range.units && Object.keys(S.range.units).length ? S.range : null;
  const RANGE_COL = { fall: '#9CCC65', dist: '#AED581', winter: '#BA68C8', crucial: '#7B1FA2', year: '#FFB74D', conc: '#BA68C8', calving: '#F48FB1', migr: '#4DD0E1' };
  const RANGE_WIN = RANGE && RANGE.classes.includes('conc') ? 'Concentration area' : 'Winter range';
  const RANGE_FALL = RANGE && RANGE.classes.includes('fall') ? 'Fall range' : RANGE && RANGE.classes.includes('dist') ? 'General range' : null;
  const rangeOf = (u) => (RANGE && RANGE.units[u]) || {};
  const rFall = (u) => !RANGE_FALL ? null : rangeOf(u).dist != null || RANGE.classes.includes('dist') ? (rangeOf(u).dist || 0) : (rangeOf(u).fall || 0) + (rangeOf(u).year || 0);
  const rWin = (u) => RANGE ? (rangeOf(u).winter || 0) + (rangeOf(u).crucial || 0) + (rangeOf(u).year || 0) + (rangeOf(u).conc || 0) : null;
  const SNOW = S.snow && S.snow.units && Object.keys(S.snow.units).length ? S.snow : null;
  const SNOW_SEASON = !!(SNOW && Object.keys(SNOW.general || {}).length);
  const SNOW_WK = 9;   // the week of Nov 3–9
  const snowDay = (i) => new Date(2001, 8, 1 + i);   // day i of the Sep–Dec window (a non-leap year)
  const snowFmt = (d) => d3.timeFormat('%b %-d')(d);
  const snowWkLabel = (i) => { const a = snowDay(7 * i), b = snowDay(Math.min(7 * i + 6, 121)); return snowFmt(a) + '–' + (a.getMonth() === b.getMonth() ? b.getDate() : snowFmt(b)); };
  const snowGen = (u, m) => SNOW && SNOW.general && SNOW.general[u] ? SNOW.general[u][m] || SNOW.general[u][''] || null : null;   // {fresh: [from, to], forage: [...], older: [...]}
  const fspan = (k) => FB[k][0] + '–' + FB[k][1];
  const TROPHY10 = new Map();
  // Some agencies (Wyoming's) report no antler points: then there's nothing to rank trophies by.
  const HAS6 = S.harvest.rows.some((a) => a[S.harvest.cols.indexOf('sixPct')] != null);
  {
    const last = C.lastYear, by = new Map();
    for (const a of S.harvest.rows) {
      const r = Object.fromEntries(S.harvest.cols.map((c, i) => [c, a[i]]));
      if (r.year <= last - 10 || r.sixPct == null || !r.antlered) continue;
      if (C.weapons.some((w) => w.key === 'all') && r.method !== 'all') continue;   // residents + nonresidents repeat the 'all' rows
      const x = by.get(r.unit) || { n: 0, t: 0 };
      x.n += r.antlered; x.t += r.antlered * r.sixPct / 100; by.set(r.unit, x);
    }
    const ok = [...by].filter(([, x]) => x.n >= 30).map(([u, x]) => [u, x.t / x.n]).sort((a, b) => b[1] - a[1]);
    const cut = Math.max(1, Math.round(ok.length * 0.1));
    ok.forEach(([u, v], i) => TROPHY10.set(u, { share: v, rank: i + 1, of: ok.length, top: i < cut, n: by.get(u).n }));
  }
  const T10_YEARS = (C.lastYear - 9) + '–' + C.lastYear;
  // The map ramp runs light-to-dark in light mode and dark-to-light in dark mode, so say which end is better.
  const SHADE = (() => { try { const cs = getComputedStyle(document.documentElement), L = (v) => { const c = d3.lab(cs.getPropertyValue(v).trim() || '#000'); return c.l; }; return L('--map-5') > L('--map-1') ? 'lighter' : 'darker'; } catch (e) { return 'darker'; } })();
  // Short label for a state-record-book county: its best rank among the state's counties for P&Y or B&C.
  const recShort = (x) => [x.py && x.py.rank <= 10 && 'P&Y #' + x.py.rank, x.bc && x.bc.rank <= 10 && 'B&C #' + x.bc.rank].filter(Boolean).join(', ') + ' for ' + x.category;
  const hasNrDraw = S.units.some((u) => u.nrDraw);
  const zoneInfo = new Map(S.zones.map((z) => [z.zone, z]));
  const zoneOfUnit = new Map();
  S.zones.forEach((z) => z.units.forEach((u) => zoneOfUnit.set(u, z.zone)));
  const harvest = S.harvest.rows.map((a) => Object.fromEntries(S.harvest.cols.map((c, i) => [c, a[i]])));
  const hasNames = S.units.some((u) => u.name);
  const hasLegal = S.units.some((u) => u.legal);
  const hasDays = harvest.some((r) => r.days != null);
  const hasSpike = harvest.some((r) => r.spikePct != null);
  const hasCapped = S.zones.some((z) => z.capped);
  const hasNrTags = S.zones.some((z) => z.nrTags != null);
  const lu = U === U.toUpperCase() ? U : U.toLowerCase();
  const where_ = (r) => (DRAW ? [r.zone] : [r.area, /^Region /.test(r.zone || '') ? r.zone : (r.zone || '').split(' ')[0]]).filter(Boolean).join(', ');
  const uname = (u) => U + ' ' + u + (unitInfo.get(u) && unitInfo.get(u).name ? ' ' + unitInfo.get(u).name : '');
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  // Species wording: elk by default; deer and others set these in their config.
  const SP = Object.assign({ key: 'elk', singular: 'elk', plural: 'elk', male: 'bull', males: 'bulls', females: 'cows', trophy: '6+', trophyPts: '6 or more points' }, C.species || {});
  const MALES = cap(SP.males), FEMALES = cap(SP.females), TROPHY_M = SP.trophyM || (SP.trophy + ' ' + SP.males);
  const TROPHY_LC = TROPHY_M[0].toLowerCase() + TROPHY_M.slice(1);
  const SPNAME = (C.species && C.species.name) || 'Elk';
  try { localStorage.setItem('bgp-last', JSON.stringify({ st: C.name, slug: C.state, sp: SP.key, spName: SPNAME })); } catch (e) { /* storage off */ }
  const unitItem = (u) => ({ k: 'u', code, id: u, label: uname(u), state: C.name, species: SPNAME, path: '/' + C.state + '/' + SP.key + '/unit/#u=' + encodeURIComponent(u) });
  // our own page for one draw hunt (the agency's page is linked from there)
  const huntHref = (h) => '/' + C.state + '/' + SP.key + '/hunt/#n=' + encodeURIComponent(h.num);
  const huntItem = (h) => ({ k: 'h', code, id: String(h.num), label: 'Hunt ' + h.num + ' ' + h.name, state: C.name, species: SPNAME, path: '/' + C.state + '/' + SP.key + '/#h=d' });
  // Migration habitat from the USGS Corridor Mapping Team, when the file is there.
  const MIG = S.mig && S.mig.units && S.mig.herds && S.mig.herds.length ? S.mig : null;
  const MIGBY = () => (MIG && MIG.herds.some((h) => h.source) ? 'USGS and WGFD' : 'USGS');
  const migOf = (u) => (MIG && MIG.units[u]) || null;
  const migPct = (v) => v == null ? '—' : v <= 0 ? '—' : v < 0.005 ? '<1%' : d3.format('.0%')(v);
  const herdName = (h) => h.name + (h.homes && h.homes.length && !h.homes.includes(C.name) ? ' (' + h.homes.join('–') + ')' : '');
  const migLine = (u) => {
    const m = migOf(u);
    if (!m) return '';
    const parts = [m.winter > 0 ? migPct(m.winter) + ' winter range' : '', m.corridor > 0 ? migPct(m.corridor) + ' corridor' : '', !m.winter && !m.corridor && m.stopover > 0 ? migPct(m.stopover) + ' stopover' : ''].filter(Boolean);
    return parts.join(', ') + ' (' + m.herds.map((r) => MIG.herds[r.h].name).join(', ') + ')';
  };
  // ---------- drive time: a ZIP code to a rough number of hours to each unit ----------
  // Straight-line miles to the unit's nearest edge (sampled along its boundary; 0 when the ZIP is inside it),
  // times 1.25 for roads, at 55 mph (tuned against real drives, e.g. Seattle to Wyoming's areas ~19 h). An estimate, not a route.
  const DRIVE = Object.assign({ zip: '', hrs: 0, ll: null }, (() => { try { return JSON.parse(localStorage.getItem('bgp-drive') || '{}') || {}; } catch (e) { return {}; } })());
  const saveDrive = () => { try { localStorage.setItem('bgp-drive', JSON.stringify(DRIVE)); } catch (e) { /* storage may be off */ } };
  const DRIVE_MAX = 12;   // the slider's top stop means any distance
  const unitPts = new Map();
  for (const f of S.geo.features) {
    const all = [];
    const walk = (c) => { if (typeof c[0] === 'number') all.push(c); else c.forEach(walk); };
    if (f.geometry) walk(f.geometry.coordinates);
    const step = Math.max(1, Math.floor(all.length / 80));
    const pts = all.filter((_, i) => i % step === 0);
    const u = f.properties.unit;
    unitPts.set(u, { f, pts: (unitPts.get(u) ? unitPts.get(u).pts : []).concat(pts) });
  }
  const miles = (a, b) => { const R = 3958.8, r = Math.PI / 180, dLa = (b[1] - a[1]) * r, dLo = (b[0] - a[0]) * r;
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  let driveMemo = new Map();
  const driveH = (u) => {
    if (!DRIVE.ll) return null;
    if (driveMemo.has(u)) return driveMemo.get(u);
    const g = unitPts.get(u);
    let v = null;
    if (g) {
      const here = [DRIVE.ll[1], DRIVE.ll[0]];
      v = d3.geoContains(g.f, here) ? 0 : d3.min(g.pts, (p) => miles(here, p)) * 1.25 / 55;
    }
    driveMemo.set(u, v);
    return v;
  };
  const huntDrive = (h) => DRIVE.ll ? d3.min(h.units, (u) => driveH(u)) ?? null : null;
  const drivePass = (v) => !DRIVE.ll || !DRIVE.hrs || DRIVE.hrs >= DRIVE_MAX || (v != null && v <= DRIVE.hrs);
  const hrsTxt = (v) => v == null ? '—' : v < 0.25 ? 'You\'re in it' : '≈ ' + (v < 10 ? d3.format('.1f')(v) : Math.round(v)) + ' h';
  function driveCtl(onChange) {
    const zip = el('input', { type: 'text', inputmode: 'numeric', maxlength: '5', pattern: '[0-9]{5}', class: 'dash-select ep-zipin', placeholder: 'ZIP', value: DRIVE.zip || '', 'aria-label': 'Your ZIP code' });
    const note = el('span', { class: 'ep-sub' });
    const rng = el('input', { type: 'range', min: 1, max: DRIVE_MAX, step: 0.5, value: DRIVE.hrs || DRIVE_MAX, 'aria-label': 'Hours of driving', disabled: !DRIVE.ll });
    const val = el('b', { class: 'ep-drivev' });
    const paint = () => { val.textContent = !DRIVE.ll ? 'Enter a ZIP' : !DRIVE.hrs || DRIVE.hrs >= DRIVE_MAX ? 'Any distance' : 'Within ' + DRIVE.hrs + ' h'; rng.disabled = !DRIVE.ll; };
    paint();
    zip.addEventListener('change', async () => {
      const z = zip.value.trim();
      if (!z) { DRIVE.zip = ''; DRIVE.ll = null; DRIVE.hrs = 0; note.textContent = ''; }
      else if (!/^\d{5}$/.test(z)) { note.textContent = ' Five digits, please.'; return; }
      else {
        const d = await fetch('/data/zip/' + z[0] + '.json').then((r) => r.ok ? r.json() : null).catch(() => null);
        if (!d || !d[z]) { note.textContent = ' ZIP not found.'; return; }
        DRIVE.zip = z; DRIVE.ll = d[z]; note.textContent = '';
      }
      driveMemo = new Map(); saveDrive(); paint(); onChange();
    });
    rng.addEventListener('input', () => { DRIVE.hrs = +rng.value; paint(); });
    rng.addEventListener('change', () => { saveDrive(); onChange(); });
    return el('div', { class: 'ep-drive' }, el('div', {}, zip, note), el('div', { class: 'ep-driverng' }, rng, val),
      el('div', { class: 'ep-sub', text: 'Rough drive: straight line to the nearest edge × 1.25 for roads, at 55 mph. Mountain roads run slower.' }));
  }
  const migPass = (u) => {
    if (!EP.mig || !MIG) return true;
    const m = migOf(u);
    return !!m && (EP.mig === 'any' || (EP.mig === 'winter' ? m.winter > 0 : m.corridor > 0));
  };

  // ---------- state, kept in the URL hash so a view can be shared ----------
  const EP = { method: C.weapons[0].key, win: '5', tag: DRAW ? C.tagOptions[0] : '', zone: '', max: 0, pub: C.pubDefault, sort: 'fit', dir: 'desc', zsort: 'success', zdir: 'desc', sel: C.defaultSel, res: 'nr', mig: '', mode: 'g', pri: '' };
  let PICKED = false;
  const SAVE_KEYS = ['method', 'win', 'tag', 'res', 'pri', 'pub'];   // planner settings remembered per planner (not the sort: it always opens on your priorities)
  const HK = { method: 'w', win: 'y', tag: 't', zone: 'z', max: 'm', pub: 'p', sort: 's', dir: 'd', sel: 'u', res: 'r', mig: 'g', mode: 'h', pri: 'k' };
  try {
    const h = new URLSearchParams(location.hash.slice(1));
    // No settings in the link: start from this hunter's saved settings for this planner (synced with their account).
    if (![...h.keys()].some((k) => ['w', 'y', 'r', 'k', 's'].includes(k))) {
      try { const saved = (JSON.parse(localStorage.getItem('bgp-settings') || '{}') || {})[code]; if (saved) for (const k of SAVE_KEYS) if (saved[k] != null) EP[k] = saved[k]; } catch (e) { /* storage off */ }
    }
    for (const [k, s] of Object.entries(HK)) if (h.has(s)) EP[k] = (k === 'max' || k === 'pub') ? +h.get(s) : h.get(s);
    // On the planner the selected unit follows the #1 ranked unit until someone taps a unit (pk=1 in the link).
    // Unit pages always take u. Older links carry u without pk: those start on the #1 unit too.
    PICKED = root.getAttribute('data-view') === 'unit' || (h.get('pk') === '1' && h.has('u'));
    if (!MNAME[EP.method]) EP.method = C.weapons[0].key;
    if (!W_YEARS[EP.win]) EP.win = '5';
    if (EP.zone && !zoneInfo.has(EP.zone)) EP.zone = '';
    if (!C.residency || EP.res !== 'r') EP.res = 'nr';
    if (EP.res === 'r' && (EP.sort === 'combo' || EP.sort === 'draw')) EP.sort = 'success';
    if (EP.sort === 'six') EP.sort = DRAW ? 'combo' : 'success';
    if (EP.sort === 'hunters' && EP.dir !== 'asc') EP.sort = 'quiet';
    if (EP.zsort === 'six') EP.zsort = 'success';
    EP.mig = '';   // migration is shown on the map, not used as a filter
    if (!WINOPTS.some(([k]) => k === EP.win)) EP.win = '5';
    if (EP.mode !== 'd') EP.mode = 'g';
  } catch (e) { /* ignore a bad hash */ }
  const saveHash = () => {
    try {
      const h = new URLSearchParams();
      for (const [k, s] of Object.entries(HK)) if (EP[k] !== '' && EP[k] != null && (k !== 'sel' || PICKED)) h.set(s, EP[k]);
      if (PICKED && root.getAttribute('data-view') !== 'unit') h.set('pk', '1');
      history.replaceState(null, '', '#' + h.toString());
    } catch (e) { /* sandboxed frames may refuse */ }
    if (root.getAttribute('data-view') !== 'unit') {
      try {
        const all = JSON.parse(localStorage.getItem('bgp-settings') || '{}') || {};
        const mine = Object.fromEntries(SAVE_KEYS.map((k) => [k, EP[k]]));
        if (JSON.stringify(all[code]) !== JSON.stringify(mine)) { all[code] = mine; localStorage.setItem('bgp-settings', JSON.stringify(all)); }
      } catch (e) { /* storage off */ }
    }
  };

  // ---------- figures ----------
  const pool = (ys, minBulls) => {
    const H = d3.sum(ys, (r) => r.harvest), N = d3.sum(ys, (r) => r.hunters);
    const withAnt = ys.filter((r) => r.antlered != null);
    const sx = withAnt.filter((r) => r.sixPct != null), sp = withAnt.filter((r) => r.spikePct != null);
    const hx = d3.sum(sx, (r) => r.antlered), hp = d3.sum(sp, (r) => r.antlered);
    const sixDen = d3.sum(ys.filter((r) => r.sixPct != null || !r.antlered), (r) => r.hunters);
    const dy = ys.filter((r) => r.days != null && r.harvest > 0);
    const antN = d3.sum(withAnt, (r) => r.hunters);
    return {
      H, N, sixN: hx,
      success: N ? H / N : null,
      bullSucc: antN ? d3.sum(withAnt, (r) => r.antlered) / antN : null,
      six: hx >= minBulls ? d3.sum(sx, (r) => r.antlered * r.sixPct) / hx / 100 : null,
      sixSucc: hx >= minBulls && sixDen ? d3.sum(sx, (r) => r.antlered * r.sixPct / 100) / sixDen : null,
      spike: hp >= minBulls ? d3.sum(sp, (r) => r.antlered * r.spikePct) / hp / 100 : null,
      cowShare: H && withAnt.length && d3.sum(withAnt, (r) => r.harvest) ? 1 - d3.sum(withAnt, (r) => r.antlered) / d3.sum(withAnt, (r) => r.harvest) : null,
      daysPer: d3.sum(dy, (r) => r.harvest) >= 3 ? d3.sum(dy, (r) => r.days) / d3.sum(dy, (r) => r.harvest) : null
    };
  };
  const drawFields = (z) => {
    const o = {};
    if (DRAW) for (const t of C.tagOptions) o['draw_' + t] = z && z.draw && z.draw[t] != null ? +z.draw[t] : null;
    return o;
  };

  const unitStats = [];
  for (const [unit, byM] of d3.group(harvest, (r) => r.unit, (r) => r.method)) {
    const info = unitInfo.get(unit) || {};
    const zone = info.zone || zoneOfUnit.get(unit) || '';
    const z = zoneInfo.get(zone);
    for (const [method, rows] of byM) {
      for (const win of Object.keys(W_YEARS)) {
        const ys = rows.filter((r) => W_YEARS[win].includes(r.year));
        if (!ys.length) continue;
        const P = pool(ys, 1);
        const r = {
          unit, method, win, zone, name: info.name || '', area: info.area || '', legal: info.legal ? (info.legal[method] || '') : '',
          capped: z && z.capped ? z.capped : '', publicShare: info.publicShare ?? null,
          mig: MIG ? (migOf(unit) ? migOf(unit).wc : 0) : null,
          fedShare: info.fedShare ?? null, stateShare: info.stateShare ?? null,
          rFall: rFall(unit), rWin: rWin(unit), water: WATER ? waterOf(unit).perSqMi : null,
          snow: !SNOW ? null : SNOW_SEASON ? (snowGen(unit, method) ? snowGen(unit, method).s : null) : (SNOW.units[unit] ? SNOW.units[unit].s[SNOW_WK] : null),
          trophy10: TROPHY10.has(unit) ? TROPHY10.get(unit).share : null,
          nrReg: info.nrDraw && info.nrDraw.regular ? info.nrDraw.regular.odds : null, nrWt: info.nrDraw && info.nrDraw.whitetail ? info.nrDraw.whitetail.odds : null,
          hunters: Math.round(P.N / ys.length), elk: Math.round(P.H / ys.length * 10) / 10,
          density: info.areaKm2 ? P.N / ys.length / (info.areaKm2 * 0.386102) : null,
          pubDensity: info.areaKm2 && info.publicShare >= 0.01 ? P.N / ys.length / (info.areaKm2 * 0.386102 * info.publicShare) : null,
          success: P.success, bullSucc: P.bullSucc, six: P.six, sixSucc: P.sixSucc, sixN: P.sixN, spike: P.spike, cowShare: P.cowShare, daysPer: P.daysPer,
          ...Object.fromEntries(EXTRA.map((x) => { const w = ys.filter((r) => r[x.src] != null && r.harvest > 0), h = d3.sum(w, (r) => r.harvest); return [x.f, h >= 10 ? d3.sum(w, (r) => r.harvest * r[x.src]) / h / 100 : null]; })),
          ...drawFields(z)
        };
        if (DRAW) for (const t of C.tagOptions) r['combo_' + t] = r.success != null && r['draw_' + t] != null ? r.success * r['draw_' + t] : null;
        unitStats.push(r);
      }
    }
  }

  const zoneStats = [];
  for (const z of S.zones) {
    const zu = z.units.map((u) => unitInfo.get(u)).filter((u) => u && u.areaKm2);
    const za = d3.sum(zu, (u) => u.areaKm2);
    const zPublic = za ? d3.sum(zu, (u) => u.areaKm2 * (u.publicShare || 0)) / za : null;
    const inZ = new Set(z.units);
    for (const w of C.weapons) {
      const rows = harvest.filter((r) => r.method === w.key && inZ.has(r.unit));
      for (const win of Object.keys(W_YEARS)) {
        const ys = rows.filter((r) => W_YEARS[win].includes(r.year));
        const P = pool(ys, 1);
        const nY = new Set(ys.map((r) => r.year)).size || 1;
        zoneStats.push({
          zone: z.zone, num: z.num, method: w.key, win, units: z.units.join(', '), area: z.area || '', capped: z.capped || '', nrTags: z.nrTags,
          publicShare: zPublic, success: P.success, bullSucc: P.bullSucc, six: P.six, sixSucc: P.sixSucc, sixN: P.sixN, cowShare: P.cowShare, daysPer: P.daysPer,
          hunters: Math.round(P.N / nY), ...drawFields(z)
        });
      }
    }
  }

  // Statewide per weapon and year: the agency's own totals when the file has them
  // (each hunter counted once), otherwise the sum of every unit.
  const stateYear = new Map();
  if (S.statewide && S.statewide.length) S.statewide.forEach((s) => stateYear.set(s.method + '|' + s.year, { harvest: +s.harvest, hunters: +s.hunters }));
  else for (const [k, rows] of d3.group(harvest, (r) => r.method + '|' + r.year)) stateYear.set(k, { harvest: d3.sum(rows, (r) => r.harvest), hunters: d3.sum(rows, (r) => r.hunters) });
  const statewide = (method, win) => {
    const ys = W_YEARS[win].map((y) => stateYear.get(method + '|' + y)).filter(Boolean);
    const N = d3.sum(ys, (s) => s.hunters);
    return N ? d3.sum(ys, (s) => s.harvest) / N : null;
  };

  // ---------- labels and formats ----------
  const key = (k) => (k === 'draw' || k === 'combo') ? k + '_' + EP.tag : k;
  const MLABEL = { combo: 'Draw odds × success', draw: 'Draw odds', success: 'Success', bullSucc: MALES + ' per hunter', sixSucc: TROPHY_M + ' per hunter', six: '% ' + SP.males + ' ' + SP.trophy + ' points', spike: 'Spikes', cowShare: FEMALES + ' in harvest', publicShare: 'Public land', hunters: 'Hunters per year', elk: cap(SP.plural) + ' per year' };
  MLABEL.fit = 'Priority match'; MLABEL.quiet = 'Low-pressure score'; MLABEL.trophy10 = SP.trophy + ' ' + SP.males + ' share, ' + T10_YEARS;
  const label = (k) => MLABEL[k] || MLABEL[k.replace(/_.*/, '')] || k;
  // What the "Rank units by" menu calls each option (plain words; MLABEL stays the short name used in headlines).
  const SLABEL = { fit: 'Best match for my priorities', combo: 'Best chance to fill a tag (draw × success)', draw: 'Easiest draw',
    success: 'Most ' + SP.plural + ' taken per hunter', bullSucc: 'Most ' + SP.males + ' taken per hunter', sixSucc: 'Trophy odds (' + TROPHY_LC + ' per hunter)',
    quiet: 'Least crowded public land', publicShare: 'Most public land', trophy10: 'Trophy units (' + SP.trophy + ' share of ' + SP.males + ', 10 years)' };
  // "My priorities": each picked factor becomes a 0–100 percentile among units with 25+ hunters a year, and the score is their average.
  const PRI = [
    { k: 'd', t: 'Easy draw', ok: () => ODDS(), v: (r) => r['draw_' + EP.tag] },
    { k: 's', t: 'High success', ok: () => true, v: (r) => r.success },
    { k: 't', t: 'Big ' + SP.males, ok: () => HAS6, v: (r) => r.sixSucc },
    { k: 'q', t: 'Low pressure', ok: () => true, v: (r) => r.pubDensity == null ? null : -r.pubDensity },
    { k: 'p', t: 'Public land', ok: () => true, v: (r) => r.publicShare },
    { k: 'b', t: 'Recent burns', ok: () => !!FIRE, v: (r) => fireOf(r.unit).forage },
    { k: 'h', t: 'Springs', ok: () => !!WATER, v: (r) => r.water },
  ];
  const priDefault = () => HAS6 ? (ODDS() ? 'dst' : 'stq') : (ODDS() ? 'dsq' : 'sqp');
  const priOn = () => { const p = PRI.filter((x) => x.ok() && (EP.pri || priDefault()).includes(x.k)); return p.length ? p : PRI.filter((x) => x.ok() && priDefault().includes(x.k)); };
  const RELIABLE = 25;   // hunters a year; below this a few lucky hunters can top any rate
  function scoreRows(rows) {
    const solid = rows.filter((r) => r.hunters >= RELIABLE);
    const rank = (vals) => { const s = vals.filter((v) => v != null).sort((a, b) => a - b); return (v) => v == null || !s.length ? null : (d3.bisectLeft(s, v) + d3.bisectRight(s, v)) / 2 / s.length; };
    const q = rank(solid.map((r) => r.pubDensity == null ? null : -r.pubDensity));
    const on = priOn().map((x) => ({ x, f: rank(solid.map(x.v)) }));
    rows.forEach((r) => {
      r.quiet = q(r.pubDensity == null ? null : -r.pubDensity);
      const ps = on.map(({ x, f }) => f(x.v(r))).filter((v) => v != null);
      r.fit = ps.length && ps.length * 2 >= on.length ? d3.mean(ps) : null;
    });
  }
  const mapKey = () => MLABEL[EP.sort] ? key(EP.sort) : 'fit';
  const fmt = (k, v) => v == null || isNaN(v) ? '—' : (k === 'fit' || k === 'quiet') ? Math.round(v * 100) + '/100' : k === 'hunters' ? comma(Math.round(v)) : (k === 'elk' || k === 'daysPer' || k === 'density' || k === 'pubDensity') ? d3.format(v < 1 ? '.2f' : '.1f')(v)
    : d3.format(/^(success|sixSucc|bullSucc|combo)/.test(k) ? '.1%' : '.0%')(v);
  const pubFlag = (v) => v != null && Math.round(v * 100) < EP.pub;
  const cowFlag = (v) => v != null && Math.round(v * 100) >= 10;
  // Trophy figures worth a second look: a share built on a handful of animals, or big bulls coming off mostly private ground.
  const TROPHY_MIN_N = 25, TROPHY_PRIVATE = 0.25;
  const trophyWarn = (r, tenYear) => {
    const n = tenYear ? (TROPHY10.get(r.unit) || {}).n : r.sixN, out = [];
    const v = tenYear ? r.trophy10 : r.sixSucc;
    if (v == null || !v) return out;
    if (n != null && n < TROPHY_MIN_N) out.push('Small sample: only ' + comma(Math.round(n)) + ' ' + SP.males + ' measured' + (tenYear ? ' in ' + T10_YEARS : ' in this window') + ', so one or two big ' + SP.males + ' swing this a lot.');
    if (r.publicShare != null && r.publicShare < TROPHY_PRIVATE) out.push('Mostly private: only ' + pct(r.publicShare) + ' public land, so big ' + SP.males + ' here may come largely from private ground (outfitters, landowner tags).');
    return out;
  };
  const sortRows = (rows, k, dir) => rows.sort((a, b) => {
    const x = a[k], y = b[k];
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    const c = (typeof x === 'number' && typeof y === 'number') ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return dir === 'asc' ? c : -c;
  });
  const RATES = /^(fit|quiet|combo|success|bullSucc|sixSucc|six)/;
  const shown = () => {
    unitStats.forEach((r) => { r.fit = r.quiet = null; });
    const rows = unitStats.filter((r) => r.win === EP.win && r.method === EP.method
      && (DRAW || !EP.tag || r.area === EP.tag) && (!EP.zone || r.zone === EP.zone) && (!EP.max || r.hunters <= EP.max) && migPass(r.unit) && drivePass(driveH(r.unit)));
    rows.forEach((r) => { r.drive = driveH(r.unit); });
    scoreRows(rows);
    const k = key(EP.sort), out = sortRows(rows, k, EP.dir);
    // Rates from a handful of hunters swing wildly, so tiny units go below the rest when ranking best-first.
    return RATES.test(k) && EP.dir !== 'asc' ? [...out.filter((r) => r.hunters >= RELIABLE), ...out.filter((r) => r.hunters < RELIABLE)] : out;
  };
  const selRow = () => unitStats.find((r) => r.unit === EP.sel && r.win === EP.win && r.method === EP.method) || null;
  const topRows = () => {
    const k = mapKey(), dir = (MLABEL[EP.sort] ? EP.dir : 'desc') === 'asc' ? 1 : -1;
    return shown().filter((r) => r[k] != null && r.hunters >= RELIABLE && !pubFlag(r.publicShare)).sort((a, b) => dir * (a[k] - b[k]));
  };

  // ---------- page skeleton ----------
  document.title = C.title + ' | Big Game Planner';
  root.replaceChildren();
  const take = el('p', { class: 'ep-take', 'aria-live': 'polite' });
  const spTabs = el('nav', { class: 'ep-sptabs', 'aria-label': C.name + ' species' });
  const modeBar = el('div', { class: 'ep-modebar' });
  root.append(el('header', { class: 'band' }, el('p', { class: 'ep-crumb' }, el('a', { href: '/', text: 'Big Game Planner' }), ' / ', el('a', { href: '/#species=' + SP.key, text: C.name }), ' / ' + SPNAME, slLink()), el('h1', { text: C.title }), spTabs, modeBar, take));
  take.classList.add('ep-gen');
  fetch('/data/nav.json?v=' + (document.currentScript ? '' : '') + Date.now().toString(36).slice(0, -3)).then((r) => r.json()).then((nav) => {
    const st = nav.find((n) => n.slug === C.state);
    if (!st || st.species.length < 2) return;
    spTabs.replaceChildren(...st.species.map((x) => x.key === SP.key
      ? el('span', { class: 'on', 'aria-current': 'page', text: x.name })
      : el('a', { href: x.path, text: x.name })));
  }).catch(() => {});

  const seg = (name, opts, cur, aria) => {
    const s = el('span', { class: 'ep-seg', role: 'group', 'aria-label': aria });
    opts.forEach(([v, t]) => {
      const b = el('button', { type: 'button', class: String(v) === String(cur) ? 'on' : null, 'aria-pressed': String(String(v) === String(cur)), text: t });
      b.addEventListener('click', () => {
        EP[name] = v;
        s.querySelectorAll('button').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        if (name === 'tag') { if (!DRAW && EP.zone && EP.tag && zoneInfo.get(EP.zone).area !== EP.tag) EP.zone = ''; buildHeads(); }
        redraw();
      });
      s.append(b);
    });
    return s;
  };
  const zoneSel = el('select', { class: 'dash-select', 'aria-label': cap(Z) });
  zoneSel.addEventListener('change', () => { EP.zone = zoneSel.value; redraw(); });
  const maxSel = el('select', { class: 'dash-select', 'aria-label': 'Maximum hunters per year' },
    ...[[0, 'Any'], [100, '100'], [250, '250'], [500, '500'], [1000, '1,000'], [2000, '2,000']].map(([v, t]) => el('option', { value: v, text: t })));
  maxSel.value = EP.max;
  maxSel.addEventListener('change', () => { EP.max = +maxSel.value; redraw(); });
  const pubVal = el('b');
  const pubSel = el('input', { type: 'range', class: 'ep-range', min: 0, max: 100, step: 5, value: EP.pub, 'aria-label': 'Flag ' + Us + ' with less public land than this percent' });
  pubSel.addEventListener('input', () => { EP.pub = +pubSel.value; redraw(); });
  let sortOpts = [];
  const sortSel = el('select', { class: 'dash-select', 'aria-label': 'Rank ' + Us + ' by' });
  const priBox = el('div', { class: 'ep-pri', role: 'group', 'aria-label': 'Your priorities' });
  const fillSort = () => {
    sortOpts = ODDS() ? ['fit', 'combo', 'success', 'sixSucc', 'trophy10', 'draw', 'quiet', 'publicShare'] : DRAW ? ['fit', 'success', 'sixSucc', 'trophy10', 'quiet', 'publicShare'] : ['fit', 'success', 'bullSucc', 'sixSucc', 'trophy10', 'quiet', 'publicShare'];
    if (!HAS6) sortOpts = sortOpts.filter((k) => !/^(six|trophy10)/.test(k));
    sortSel.replaceChildren(...sortOpts.map((k) => el('option', { value: k, text: SLABEL[k] || label(k) })));
    sortSel.value = sortOpts.includes(EP.sort) ? EP.sort : '';
    if (!sortSel.value) sortSel.selectedIndex = -1;
  };
  fillSort();
  sortSel.addEventListener('change', () => { EP.sort = sortSel.value; EP.dir = 'desc'; redraw(); });
  const tagOpts = NOTAG ? [] : DRAW ? C.tagOptions.map((t) => [t, t + ' tag']) : [['', 'Both'], ...C.tagOptions.map((t) => [t, t])];
  const ctl = (t, c) => el('label', {}, el('span', { class: 'ep-lbl', text: t }), c);
  let tagLbl = null;
  function resSwitch() {
    const b = el('button', { type: 'button', role: 'switch', class: 'ep-switch', 'aria-checked': String(EP.res === 'r') },
      el('span', { class: 'ep-sw-off', text: 'Nonresident' }), el('span', { class: 'ep-sw-track', 'aria-hidden': 'true' }, el('span', { class: 'ep-sw-knob' })), el('span', { class: 'ep-sw-on', text: 'Resident' }));
    b.setAttribute('aria-label', 'Idaho resident');
    b.addEventListener('click', () => {
      EP.res = EP.res === 'r' ? 'nr' : 'r';
      b.setAttribute('aria-checked', String(EP.res === 'r'));
      if (EP.res === 'r' && (EP.sort === 'combo' || EP.sort === 'draw')) { EP.sort = 'fit'; EP.dir = 'desc'; }
      redraw();
    });
    return b;
  }
  const pubLbl = el('label', {}, el('span', {}, 'Flag ' + Us + ' under ', pubVal, ' public land'), pubSel);
  // Zone and crowding filters sit in a collapsed "More filters" box; it opens on its own when one is in use.
  const moreSum = el('summary', {});
  const moreBox = el('details', { class: 'ep-more', open: !!(EP.zone || EP.max) }, moreSum,
    el('div', { class: 'ep-more-body' }, ZONES ? ctl(cap(Z), zoneSel) : null, ctl('Max. hunters per year', maxSel), ctl('Drive time from your ZIP', driveCtl(() => { moreCount(); redraw(); }))));
  const moreCount = () => { const n = [EP.zone, EP.max, DRIVE.ll && DRIVE.hrs && DRIVE.hrs < DRIVE_MAX].filter(Boolean).length; moreSum.textContent = 'More filters' + (n ? ' (' + n + ' on)' : ''); };
  moreCount();
  [zoneSel, maxSel].forEach((x) => x.addEventListener('change', moreCount));
  root.append(el('div', { class: 'ep-controls' },
    ctl(C.methodWord || 'Weapon', seg('method', C.weapons.map((w) => [w.key, w.label]), EP.method, C.methodWord || 'Weapon')),
    ctl('Averaging window', seg('win', WINOPTS, EP.win, 'Averaging window')),
    NOTAG ? null : C.residency ? el('div', { class: 'ep-stack' }, tagLbl = ctl(C.tagLabel, seg('tag', tagOpts, EP.tag, C.tagLabel)), resSwitch()) : ctl(C.tagLabel, seg('tag', tagOpts, EP.tag, C.tagLabel)),
    el('div', { class: 'ep-rankby' }, ctl('Rank ' + Us + ' by', sortSel), priBox), pubLbl, moreBox));
  const intro = el('p', { class: 'ep-note', text: C.intro });
  root.append(intro);

  const kState = el('div', { class: 'ep-big' }), kStateL = el('p', { class: 'ep-kl' }), kStateS = el('div', { class: 'ep-sub' });
  const kTop = el('div', { class: 'ep-big' }), kTopL = el('p', { class: 'ep-kl' }), kTopS = el('div', { class: 'ep-sub' });
  // Expandable detail under the statewide and top-unit cards: the years behind the statewide figure, and the top 5.
  const kStateB = el('div', { class: 'ep-kbody' }), kTopB = el('div', { class: 'ep-kbody' });
  const kStateD = el('details', { class: 'ep-kdet' }, el('summary', { text: 'See the numbers behind it' }), kStateB);
  let topN = 5;
  const kTopSum = el('summary', { text: 'Show the top 5' });
  const kTopD = el('details', { class: 'ep-kdet' }, kTopSum, kTopB);
  const kSelL = el('p', { class: 'ep-kl' });
  const kSel = el('div', { class: 'ep-big' }), kSelS = el('div', { class: 'ep-sub' }), kSelA = el('a', { class: 'ep-open' });
  root.append(el('div', { class: 'ep-kpis' },
    el('div', { class: 'ep-card' }, kStateL, kState, kStateS, kStateD),
    el('div', { class: 'ep-card' }, kTopL, kTop, kTopS, kTopD),
    el('div', { class: 'ep-card' }, kSelL, kSel, kSelS, kSelA)));
  // What it costs: license, tag, application and point fees for the hunters picked (fees.json).
  const FEES = S.fees && S.fees.states && S.fees.states[code.slice(0, 2)];
  const FEESP = FEES && FEES[SP.key];
  const costBox = el('div', { class: 'ep-costs' });
  const costCap = el('p', { class: 'ep-cap' });
  if (FEESP) root.append(el('section', { class: 'ep-card ep-costcard' }, el('h2', { text: 'What it costs' }), costCap, costBox));
  const usd = (v) => '$' + d3.format(',')(Math.round(v * 100) / 100).replace(/(\.\d)$/, '$10');
  const costWho = () => {
    const keys = C.weapons.map((w) => w.key);
    if (keys.includes('res') && keys.includes('nr')) return EP.method === 'res' ? ['res'] : EP.method === 'nr' ? ['nr'] : ['res', 'nr'];
    if (C.residency) return [EP.res === 'r' ? 'res' : 'nr'];
    return ['res', 'nr'];
  };
  function drawCost() {
    if (!FEESP) return;
    const who = costWho();
    const NEED = { apply: 'To apply', hunt: 'To hunt', opt: 'Optional' };
    costCap.textContent = C.name + ' ' + SP.name.toLowerCase() + ' fees, ' + FEES.year + (who.length === 2 ? ', for residents and nonresidents' : who[0] === 'res' ? ', for residents' : ', for nonresidents')
      + (who.some((k) => (FEESP[k] || []).some((x) => x.upfront))
        ? '. You send the license fee with your application, and it comes back if you don\'t draw: only the "To apply" items are kept. "To hunt" is everything you need in the field once you draw. Prices change, and agencies add small processing fees: check before you buy.'
        : '. "To apply" is what you pay up front and don\'t get back; "To hunt" adds the license and tag you need in the field. Prices change, and agencies add small processing fees: check before you buy.');
    costBox.replaceChildren(...who.map((k) => {
      const items = FEESP[k] || [];
      const sum = (f) => d3.sum(items.filter(f), (x) => x.$);
      const apply = sum((x) => x.need === 'apply'), hunt = apply + sum((x) => x.need === 'hunt');
      const up = sum((x) => x.upfront);   // Wyoming and Montana nonresident combos: the license is paid with the application and refunded if you don't draw
      const url = k === 'nr' && FEES.urlNr ? FEES.urlNr : FEES.url;
      return el('div', { class: 'ep-costcol' },
        el('h3', { text: k === 'res' ? 'Residents' : 'Nonresidents' }),
        el('div', { class: 'ep-costtot' },
          apply ? el('div', {}, el('span', { text: up ? 'Send when you apply' : 'To apply' }), el('b', { text: usd(apply + up) }),
            up ? el('span', { class: 'ep-costup', text: usd(up) + ' back if you don\'t draw, so ' + usd(apply) + ' is what it costs you' }) : null) : null,
          el('div', {}, el('span', { text: 'To hunt' }), el('b', { text: usd(hunt) }))),
        el('div', { class: 'ep-costtab' }, ...items.map((x) => el('div', { class: 'ep-costrow ep-cost-' + x.need },
          el('div', { class: 'ep-costitem' }, el('div', { text: x.t }), x.n ? el('div', { class: 'ep-costnote', text: x.n }) : null),
          el('div', { class: 'ep-costneed', text: x.upfront ? 'With the application, refundable' : NEED[x.need] || '' }),
          el('div', { class: 'ep-costamt', text: usd(x.$) })))),
        el('p', { class: 'ep-costsrc' }, el('a', { href: url, target: '_blank', rel: 'noopener', text: AG.fw + ' fee list' })));
    }).concat((FEES.notes || []).length ? [el('p', { class: 'ep-costnotes', text: FEES.notes.join(' ') })] : []));
  }

  const card = (title, cap, body) => el('section', { class: 'ep-card' }, title, el('p', { class: 'ep-cap', text: cap }), body);
  const mapTitle = el('h2'), mapBox = el('div', { class: 'ep-map' });
  root.append(card(mapTitle, 'Each ' + lu + ' is shaded by the score you\'re ranking by: ' + SHADE + ' green is better. ' + (SHADE === 'lighter' ? 'Unshaded' : 'Gray') + ' ' + Us + ' are filtered out or have no data for this weapon. The color scale is set by ' + Us + ' with 25+ hunters a year, so tiny ' + Us + ' with a lucky year don\'t wash out the rest. Orange outlines mark the top 5 (among ' + Us + ' with 25+ hunters a year). Red stripes mark ' + Us + ' under your public-land flag.' + (S.split ? ' The thin dark line marks the ' + C.tagOptions.join(' / ') + (C.areaColumn ? ' split.' : ' tag split.') : '') + ' ' + cap(U) + ' numbers are labeled where they fit; the smallest ' + Us + ' may go unlabeled. Point at a ' + lu + ' for its numbers; tap one to open its page.' + (MIG ? ' Blue dots mark ' + Us + ' with ' + MIGBY() + '-mapped ' + MIG.species + ' winter range or migration corridors. Open a ' + lu + ' page to see the herds and the migration layer.' : ''), mapBox));
  const scatBox = el('div', { class: 'ep-chart' });
  const scatTitle = el('h2');
  const scatCap = el('p', { class: 'ep-cap' });
  root.append(el('section', { class: 'ep-card' }, scatTitle, scatCap, scatBox));
  const trendTitle = el('h2'), trendBox = el('div', { class: 'ep-trend' });
  root.append(card(trendTitle, 'Single-season figures for one ' + lu + ' are built from a handful of hunters and animals, so they jump around. The bold line pools three seasons; the faint dots are single seasons. The ' + SP.trophy + ' point share is only shown for seasons with at least 10 ' + SP.males + ' (hollow marks along the bottom are seasons with fewer). Point anywhere on the chart for that year\'s counts.', trendBox));

  const unitCount = el('span');
  const uHead = el('tr'), uBody = el('tbody');
  const uPanel = el('div', { class: 'ep-colpanel', hidden: true }), zPanel = el('div', { class: 'ep-colpanel', hidden: true });
  const colBtn = (panel, which) => {
    const b = el('button', { type: 'button', class: 'ep-colbtn', 'aria-expanded': 'false', text: 'Columns' });
    b.addEventListener('click', () => { panel.hidden = !panel.hidden; b.setAttribute('aria-expanded', String(!panel.hidden)); if (!panel.hidden) drawPanel(which); });
    return b;
  };
  // The two big tables fold up like the notes at the bottom; each remembers whether you left it open.
  const fold = (key, title, sub, ...body) => {
    const d = el('details', { class: 'ep-card ep-fold' }, el('summary', {}, el('h2', { text: title }), sub), ...body);
    try { d.open = localStorage.getItem('bgp-open-' + key) === '1'; } catch (e) { /* storage may be off */ }
    d.addEventListener('toggle', () => { try { localStorage.setItem('bgp-open-' + key, d.open ? '1' : '0'); } catch (e) { /* storage may be off */ } });
    return d;
  };
  const unitSum = el('span', { class: 'ep-foldsub' });
  root.append(fold('units', 'All ' + Us, unitSum,
    el('div', { class: 'ep-tablehead' }, el('p', { class: 'ep-cap' }, unitCount, ' Tap a column heading to sort by it (tap again to reverse), or a row to chart it. Drag a heading left or right to move it, or use Columns to hide or reorder fields.'), colBtn(uPanel, 'unit')),
    uPanel,
    el('div', { class: 'ep-tablewrap' }, el('table', { 'aria-label': cap(Us) }, el('thead', {}, uHead), uBody))));
  const zHead = el('tr'), zBody = el('tbody');
  if (ZONES) root.append(fold('zones', 'All ' + Zs, el('span', { class: 'ep-foldsub', text: S.zones.length + ' ' + Zs }),
    el('div', { class: 'ep-tablehead' }, el('p', { class: 'ep-cap', text: C.zoneCaption + ' Tap a heading to sort, or a row to filter the page to that ' + Z + '. Drag headings or use Columns to arrange the fields.' }), colBtn(zPanel, 'zone')),
    zPanel,
    el('div', { class: 'ep-tablewrap' }, el('table', { 'aria-label': cap(Zs) }, el('thead', {}, zHead), zBody))));

  // Sections above belong to the general-season view; the draw-hunt view sits beside them.
  [...root.children].forEach((c) => { if (c.tagName !== 'HEADER') c.classList.add('ep-gen'); });
  const permBox = el('div', { class: 'ep-drawmode' });
  root.append(permBox);
  const notes = el('ul');
  C.notes.forEach(([b, t]) => notes.append(el('li', {}, el('b', { text: b }), ' ' + t)));
  notes.append(el('li', {}, el('b', { text: 'Sources:' }), ' ' + C.sources));
  root.append(el('details', {}, el('summary', { text: 'How these numbers are worked out, and what to watch for' }), notes));
  root.append(el('p', { class: 'ep-foot', text: 'Data built ' + S.built + '. ' + C.foot }));

  // ---------- table columns ----------
  const L = true;
  const unitCols = () => [
    { f: 'unit', t: U, l: L, v: (r) => r.unit },
    hasNames && { f: 'name', t: 'Name', l: L, v: (r) => r.name },
    !DRAW && !NOTAG && { f: 'area', t: C.areaColumn || 'Tag', l: L, v: (r) => r.area },
    hasLegal && { f: 'legal', t: 'Legal ' + SP.plural + ' (' + C.regYear + ')', l: L, v: (r) => r.legal || '—' },
    EP.sort === 'fit' && { f: 'fit', t: 'Priority match', v: (r) => fmt('fit', r.fit) },
    EP.sort === 'quiet' && { f: 'pubDensity', t: 'Hunters per sq mi of public land', v: (r) => fmt('pubDensity', r.pubDensity) },
    ODDS() && { f: 'combo', t: 'Draw × success (' + EP.tag + ')', v: (r) => pct(r['combo_' + EP.tag], '.1%') },
    { f: 'success', t: 'Success', v: (r) => pct(r.success, '.1%') },
    !DRAW && { f: 'bullSucc', t: MALES + ' per hunter', v: (r) => pct(r.bullSucc, '.1%') },
    HAS6 && { f: 'sixSucc', t: TROPHY_M + ' per hunter', v: (r) => pct(r.sixSucc, '.1%'), tw: false },
    { f: 'cowShare', t: FEMALES + ' in harvest', flag: 'cow' },
    HAS6 && { tw: true, f: 'trophy10', t: SP.trophy + ' ' + SP.males + ', 10 yr', v: (r) => r.trophy10 == null ? '—' : (TROPHY10.get(r.unit).top ? '🏆 ' : '') + pct(r.trophy10) + (RECU[r.unit] ? ' 📖' : '') },
    { f: 'publicShare', t: 'Public land', flag: 'pub' },
    LAND && { f: 'fedShare', t: 'Federal land', v: (r) => pct(r.fedShare) },
    LAND && { f: 'stateShare', t: 'State land', v: (r) => pct(r.stateShare) },
    hasNrDraw && { f: 'nrReg', t: 'NR draw, regular deer (' + C.nrDrawYear + ')', v: (r) => r.nrReg == null ? 'No tag' : pct(r.nrReg) },
    hasNrDraw && { f: 'nrWt', t: 'NR draw, whitetail (' + C.nrDrawYear + ')', v: (r) => r.nrWt == null ? 'No tag' : pct(r.nrWt) },
    WATER && { f: 'water', t: 'Springs per sq mi', v: (r) => r.water == null ? '—' : d3.format('.2f')(r.water) },
    RANGE_FALL && { f: 'rFall', t: RANGE_FALL, v: (r) => pct(r.rFall) },
    RANGE && { f: 'rWin', t: RANGE_WIN, v: (r) => pct(r.rWin) },
    SNOW && { f: 'snow', t: SNOW_SEASON ? '6+ in snow in season' : '6+ in snow, ' + snowWkLabel(SNOW_WK), v: (r) => r.snow == null ? '—' : r.snow + '%' },
    MIG && { f: 'mig', t: 'Winter range or corridor', v: (r) => migOf(r.unit) ? migPct(r.mig) || '—' : '—' },
    ...(DRAW ? C.tagOptions.map((t) => ODDS() ? ({ f: 'draw_' + t, t: 'Draw odds (' + t + ')', v: (r) => r['draw_' + t] == null ? 'No ' + t + ' tag' : pct(r['draw_' + t]) }) : ({ f: 'draw_' + t, t: t + ' tag (resident)', l: L, v: (r) => resTag(r, t) })) : []),
    ...EXTRA.map((x) => ({ f: x.f, t: x.t, v: (r) => pct(r[x.f]) })),
    hasSpike && { f: 'spike', t: 'Spikes', v: (r) => pct(r.spike) },
    hasDays && { f: 'daysPer', t: 'Days per ' + SP.singular, v: (r) => fmt('daysPer', r.daysPer) },
    { f: 'hunters', t: 'Hunters/yr', v: (r) => comma(r.hunters) },
    { f: 'density', t: 'Hunters per sq mi', v: (r) => r.density == null ? '—' : d3.format(r.density < 1 ? '.2f' : '.1f')(r.density) },
    { f: 'elk', t: cap(SP.plural) + '/yr', v: (r) => d3.format('.1f')(r.elk) },
    ZONES && { f: 'zone', t: cap(Z), l: L, v: (r) => r.zone },
    hasCapped && { f: 'capped', t: 'Capped', l: L, v: (r) => r.capped },
    DRIVE.ll && { f: 'drive', t: 'Drive from ' + DRIVE.zip + ' (est.)', v: (r) => hrsTxt(r.drive) }
  ].filter(Boolean);
  const zoneCols = () => [
    { f: 'zone', t: cap(Z), l: L, v: (r) => r.zone },
    { f: 'units', t: cap(Us), l: L, v: (r) => r.units },
    { f: 'success', t: 'Success', v: (r) => pct(r.success, '.1%') },
    ...(DRAW ? C.tagOptions.map((t) => ODDS() ? ({ f: 'draw_' + t, t: 'Draw odds (' + t + ')', v: (r) => r['draw_' + t] == null ? 'No ' + t + ' tag' : pct(r['draw_' + t]) }) : ({ f: 'draw_' + t, t: t + ' tag (resident)', l: L, v: (r) => resTag(r, t) })) : []),
    !DRAW && { f: 'bullSucc', t: MALES + ' per hunter', v: (r) => pct(r.bullSucc, '.1%') },
    HAS6 && { f: 'sixSucc', t: TROPHY_M + ' per hunter', v: (r) => pct(r.sixSucc, '.1%'), tw: false },
    { f: 'cowShare', t: FEMALES + ' in harvest', flag: 'cow' },
    { f: 'publicShare', t: 'Public land', flag: 'pub' },
    hasDays && { f: 'daysPer', t: 'Days per ' + SP.singular, v: (r) => fmt('daysPer', r.daysPer) },
    { f: 'hunters', t: 'Hunters/yr', v: (r) => comma(r.hunters) },
    hasNrTags && { f: 'nrTags', t: 'NR tags ' + C.tagYear, v: (r) => r.nrTags == null ? '—' : comma(r.nrTags) },
    hasCapped && { f: 'capped', t: 'Capped', l: L, v: (r) => r.capped },
    !DRAW && { f: 'area', t: C.areaColumn || 'Tag', l: L, v: (r) => r.area }
  ].filter(Boolean);
  const ASC_FIRST = ['unit', 'name', 'area', 'legal', 'zone', 'units', 'capped', 'daysPer', 'density', 'drive'];
  const trophyCell = (c, r) => {
    const w = trophyWarn(r, c.tw), td = el('td', { text: (w.length ? '⚑ ' : '') + c.v(r) });
    if (w.length) { td.className = 'ep-tw'; td.title = w.join(' '); }
    return td;
  };
  const flagCell = (kind, v) => {
    const on = kind === 'pub' ? pubFlag(v) : cowFlag(v);
    const c = el('td', { text: (on ? '⚑ ' : '') + pct(v) });
    if (on) {
      c.className = kind === 'pub' ? 'ep-pub' : 'ep-cow';
      c.title = kind === 'pub' ? 'Only ' + pct(v) + ' public land, under your ' + EP.pub + '% flag' : 'Antlerless ' + SP.plural + ' made up ' + pct(v) + ' of the harvest';
    }
    return c;
  };
  // ---------- column order and visibility, remembered per state in this browser ----------
  const PREF_KEY = 'bgp-columns-' + code;
  let colPrefs = { unit: { order: [], hidden: [] }, zone: { order: [], hidden: [] } };
  try { const saved = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); if (saved && saved.unit && saved.zone) colPrefs = saved; } catch (e) { /* storage may be off */ }
  const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(colPrefs)); } catch (e) { /* storage may be off */ } };
  const colsFor = (which) => which === 'zone' ? zoneCols() : unitCols();
  // All columns in the viewer's order (first column stays put), hidden ones included.
  const ordered = (which) => {
    const all = colsFor(which), first = all[0], rest = all.slice(1);
    const order = colPrefs[which].order.filter((f) => rest.some((c) => c.f === f));
    const out = order.map((f) => rest.find((c) => c.f === f));
    rest.forEach((c, i) => { if (!order.includes(c.f)) { const prev = rest.slice(0, i).map((x) => x.f).reverse().find((f) => out.some((o) => o.f === f)); out.splice(prev ? out.findIndex((o) => o.f === prev) + 1 : 0, 0, c); } });
    return [first, ...out];
  };
  const visible = (which) => ordered(which).filter((c, i) => i === 0 || !colPrefs[which].hidden.includes(c.f));
  const setOrder = (which, fields) => { colPrefs[which].order = fields; savePrefs(); };
  const moveCol = (which, f, to) => {
    const rest = ordered(which).slice(1).map((c) => c.f);
    const from = rest.indexOf(f);
    if (from < 0) return;
    rest.splice(from, 1); rest.splice(Math.max(0, Math.min(rest.length, to)), 0, f);
    setOrder(which, rest);
  };
  function drawPanel(which) {
    const panel = which === 'zone' ? zPanel : uPanel;
    const cols = ordered(which), hidden = colPrefs[which].hidden;
    const list = el('ol', { class: 'ep-collist' });
    cols.forEach((c, i) => {
      const li = el('li');
      const cb = el('input', { type: 'checkbox', id: 'col-' + which + '-' + c.f, checked: !hidden.includes(c.f), disabled: i === 0 });
      cb.addEventListener('change', () => {
        const h = colPrefs[which].hidden.filter((f) => f !== c.f);
        if (!cb.checked) h.push(c.f);
        colPrefs[which].hidden = h; savePrefs(); drawTables();
      });
      const lab = el('label', { for: cb.id, text: c.t + (i === 0 ? ' (always shown)' : '') });
      const mv = (d, txt, aria) => {
        const b = el('button', { type: 'button', class: 'ep-mv', text: txt, 'aria-label': aria, disabled: i === 0 || (d < 0 && i === 1) || (d > 0 && i === cols.length - 1) });
        b.addEventListener('click', () => { moveCol(which, c.f, i - 1 + d); drawTables(); drawPanel(which); const again = panel.querySelector('[data-f="' + c.f + '"] .ep-mv' + (d < 0 ? ':first-of-type' : ':last-of-type')); if (again && !again.disabled) again.focus(); });
        return b;
      };
      li.setAttribute('data-f', c.f);
      li.append(cb, lab, mv(-1, '←', 'Move ' + c.t + ' left'), mv(1, '→', 'Move ' + c.t + ' right'));
      list.append(li);
    });
    const reset = el('button', { type: 'button', class: 'ep-reset', text: 'Reset columns' });
    reset.addEventListener('click', () => { colPrefs[which] = { order: [], hidden: [] }; savePrefs(); drawTables(); drawPanel(which); });
    const done = el('button', { type: 'button', class: 'ep-reset', text: 'Done' });
    done.addEventListener('click', () => { panel.hidden = true; const b = panel.parentNode.querySelector('.ep-colbtn'); if (b) { b.setAttribute('aria-expanded', 'false'); b.focus(); } });
    panel.replaceChildren(el('p', { class: 'ep-cap', text: 'Uncheck a field to hide it. The arrows move it left or right in the table.' }), list, el('div', { class: 'ep-colactions' }, reset, done));
  }

  let dragField = null;
  const head = (tr, cols, isZone) => {
    const which = isZone ? 'zone' : 'unit';
    tr.replaceChildren(...cols.map((c, i) => {
      const cur = isZone ? EP.zsort : EP.sort, dir = isZone ? EP.zdir : EP.dir;
      const on = c.f === cur;
      const th = el('th', { 'data-field': c.f, tabindex: 0, class: [c.l ? 'l' : '', on ? 'ep-' + dir : ''].join(' ').trim() || null, 'aria-sort': on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none', text: c.t });
      const go = () => {
        const first = ASC_FIRST.includes(c.f) ? 'asc' : 'desc';
        if (isZone) { EP.zdir = EP.zsort === c.f ? (EP.zdir === 'asc' ? 'desc' : 'asc') : first; EP.zsort = c.f; }
        else { EP.dir = EP.sort === c.f ? (EP.dir === 'asc' ? 'desc' : 'asc') : first; EP.sort = c.f; if (sortOpts.includes(c.f)) sortSel.value = c.f; }
        redraw();
      };
      th.addEventListener('click', go);
      th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      if (i > 0) {
        th.draggable = true;
        th.addEventListener('dragstart', (e) => { dragField = which + ':' + c.f; th.classList.add('ep-dragging'); try { e.dataTransfer.setData('text/plain', c.f); e.dataTransfer.effectAllowed = 'move'; } catch (err) { /* ignore */ } });
        th.addEventListener('dragend', () => { dragField = null; tr.querySelectorAll('th').forEach((x) => x.classList.remove('ep-dragging', 'ep-drop-l', 'ep-drop-r')); });
        th.addEventListener('dragover', (e) => {
          if (!dragField || !dragField.startsWith(which + ':')) return;
          e.preventDefault();
          const r = th.getBoundingClientRect(), left = e.clientX < r.left + r.width / 2;
          tr.querySelectorAll('th').forEach((x) => x.classList.remove('ep-drop-l', 'ep-drop-r'));
          th.classList.add(left ? 'ep-drop-l' : 'ep-drop-r');
        });
        th.addEventListener('drop', (e) => {
          if (!dragField || !dragField.startsWith(which + ':')) return;
          e.preventDefault();
          const f = dragField.split(':')[1];
          if (f !== c.f) {
            const r = th.getBoundingClientRect(), left = e.clientX < r.left + r.width / 2;
            const rest = ordered(which).slice(1).map((x) => x.f).filter((x) => x !== f);
            let to = rest.indexOf(c.f) + (left ? 0 : 1);
            rest.splice(to, 0, f); setOrder(which, rest);
            drawTables();
            const panel = isZone ? zPanel : uPanel; if (!panel.hidden) drawPanel(which);
          }
        });
      }
      return th;
    }));
  };
  const buildHeads = () => { head(uHead, visible('unit'), false); head(zHead, visible('zone'), true); };

  // ---------- drawing ----------
  const T = (x) => document.createTextNode(x);
  const B = (x) => el('b', { text: x });

  function drawText() {
    pubVal.textContent = EP.pub + '%';
    const zs = S.zones.filter((z) => DRAW || !EP.tag || z.area === EP.tag).slice().sort((a, b) => a.num != null ? a.num - b.num : String(a.zone).localeCompare(String(b.zone)));
    zoneSel.replaceChildren(el('option', { value: '', text: 'All ' + Zs }), ...zs.map((z) => el('option', { value: z.zone, text: DRAW ? z.zone + ' (' + cap(Us) + ' ' + z.units.join(', ') + ')' : z.zone })));
    zoneSel.value = EP.zone;
    moreCount(); if (EP.zone) moreBox.open = true;
    priBox.hidden = EP.sort !== 'fit';
    if (EP.sort === 'fit') {
      const on = new Set(priOn().map((x) => x.k));
      priBox.replaceChildren(el('span', { class: 'ep-pri-l', text: 'What matters to you (pick any):' }), ...PRI.filter((x) => x.ok()).map((x) => {
        const b = el('button', { type: 'button', class: on.has(x.k) ? 'on' : null, 'aria-pressed': String(on.has(x.k)), text: (on.has(x.k) ? '✓ ' : '') + x.t });
        b.addEventListener('click', () => {
          const n = new Set(on); if (n.has(x.k)) { if (n.size > 1) n.delete(x.k); } else n.add(x.k);
          EP.pri = PRI.filter((y) => n.has(y.k)).map((y) => y.k).join(''); if (EP.pri === priDefault()) EP.pri = ''; redraw();
        });
        return b;
      }));
    }

    const k = mapKey(), rows = topRows(), t = rows[0];
    if (!PICKED && t) EP.sel = t.unit;   // follow the #1 unit until a unit is tapped
    kSelL.textContent = PICKED ? 'Selected ' + U : 'Selected ' + U + ': the #1 ' + lu + ' (tap any ' + lu + ' to change)';
    const asc = MLABEL[EP.sort] && EP.dir === 'asc';
    const M = MNAME[EP.method];
    const where = DRAW ? ', ' + (RES() ? 'resident ' : 'nonresident ') + EP.tag + ' tag' + (EP.zone ? ' in the ' + EP.zone + ' ' + Z : '')
      : (EP.tag ? ', ' + EP.tag + ' tag' : '') + (EP.zone ? ', in ' + EP.zone : '');
    const lead = cap(M) + where + ', ' + (EP.win === '1' ? LAST + ' season' : W_SHORT[EP.win] + ' average');
    const scope = [];
    if (EP.max) scope.push('with ' + comma(EP.max) + ' or fewer hunters a year');
    if (EP.pub > 0) scope.push('with at least ' + EP.pub + '% public land');
    if (!t) take.replaceChildren(T(lead + ': no ' + lu + (scope.length ? ' ' + scope.join(' and ') : '') + ' has enough data to rank. Loosen a filter to see one.'));
    else {
      const parts = [T(lead + ': ' + (scope.length ? 'of the ' + rows.length + ' ' + (rows.length === 1 ? U : Us) + ' ' + scope.join(' and ') + ', ' : '')),
        B(uname(t.unit)), T((where_(t) ? ' (' + where_(t) + ')' : '') + ' ' + (asc ? 'has the lowest ' : k === 'fit' ? 'is the best match for ' + priOn().map((x) => x.t.toLowerCase()).join(' + ') + ': ' : k === 'quiet' ? 'is the least crowded: ' : k === 'trophy10' ? 'has the highest share of ' + SP.trophy + ' ' + SP.males + ' (' + T10_YEARS + ', all weapons): ' : 'ranks first on ' + label(k).toLowerCase() + ': ')), el('b', { class: 'hit', text: k === 'quiet' ? fmt('density', t.pubDensity) + ' hunters per sq mi of public land' : fmt(k, t[k]) }), T('.')];
      const facts = [['success', ' success'], ODDS() && ['draw_' + EP.tag, ' ' + EP.tag + '-tag draw odds'], ['sixSucc', ' ' + TROPHY_LC + ' per hunter'], k !== 'quiet' && ['pubDensity', ' hunters per sq mi of public land'], ['publicShare', ' public land']]
        .filter((f) => f && f[0] !== k && t[f[0]] != null);
      if (facts.length) {
        parts.push(T(' It also has '));
        facts.forEach(([f, l], i) => parts.push(el('span', { text: fmt(f, t[f]) }), T(l + (i === facts.length - 1 ? '.' : i === facts.length - 2 ? ' and ' : ', '))));
      }
      if (t.legal) parts.push(T(' Legal ' + SP.plural + ' in ' + C.regYear + ': ' + t.legal + '.'));
      if (RES()) parts.push(T(t['draw_' + EP.tag] == null ? ' Its zone has no ' + EP.tag + ' tag.' : cappedFor(t.capped, EP.tag) ? ' Its zone is capped for the ' + EP.tag + ' tag, so resident tags can sell out on sale day.' : ' Its ' + EP.tag + ' tag is sold OTC.'));
      if (cowFlag(t.cowShare) && (k === 'success' || k === 'six' || k === 'sixSucc')) parts.push(T(' Heads up: ' + SP.females + ' were ' + pct(t.cowShare) + ' of its harvest.'));
      if (k === 'sixSucc' || k === 'trophy10' || (k === 'fit' && priOn().some((x) => x.k === 't'))) trophyWarn(t, k === 'trophy10').forEach((w) => parts.push(T(' ⚑ ' + w)));
      if (rows[1]) parts.push(T(' Next is ' + uname(rows[1].unit) + (DRAW ? ' (' + rows[1].zone + ')' : '') + ' at ' + (k === 'quiet' ? fmt('density', rows[1].pubDensity) + ' per sq mi' : fmt(k, rows[1][k])) + '.'));
      take.replaceChildren(...parts);
    }

    kStateL.textContent = 'Statewide success, ' + M + ', ' + W_SHORT[EP.win];
    kState.textContent = pct(statewide(EP.method, EP.win), '.1%');
    kStateS.textContent = S.statewide && S.statewide.length ? cap(SP.plural) + ' taken ÷ hunters, statewide general-season totals for this weapon' : cap(SP.plural) + ' taken ÷ hunters, every general-season ' + lu + ' for this weapon';
    {
      const ys = W_YEARS[EP.win].slice().sort((a, b) => b - a).map((y) => [y, stateYear.get(EP.method + '|' + y)]).filter((x) => x[1]);
      const agency = S.statewide && S.statewide.length;
      const big = unitStats.filter((x) => x.win === EP.win && x.method === EP.method && x.hunters > 0).sort((a, b) => b.hunters - a.hunters);
      const allH = d3.sum(big, (x) => x.hunters);
      kStateB.replaceChildren(
        el('table', { class: 'ep-ktable' }, el('thead', {}, el('tr', {}, ...['Year', 'Hunters', cap(SP.plural) + ' taken', 'Success'].map((h, i) => el('th', { class: i ? null : 'l', text: h })))),
          el('tbody', {}, ...ys.map(([y, v]) => el('tr', {}, el('td', { class: 'l', text: String(y) }), el('td', { text: comma(v.hunters) }), el('td', { text: comma(v.harvest) }), el('td', { text: pct(v.hunters ? v.harvest / v.hunters : null, '.1%') }))),
            ys.length > 1 ? el('tr', { class: 'ep-ktot' }, el('td', { class: 'l', text: 'All ' + ys.length }), el('td', { text: comma(d3.sum(ys, (x) => x[1].hunters)) }), el('td', { text: comma(d3.sum(ys, (x) => x[1].harvest)) }), el('td', { text: pct(statewide(EP.method, EP.win), '.1%') })) : null)),
        el('p', { class: 'ep-sub', text: agency ? 'From ' + C.name + '\'s own statewide ' + M + ' totals, which count each hunter once.' : 'Added up from every ' + lu + '\'s general-season ' + M + ' report, so a hunter who hunted two ' + Us + ' counts twice.' }),
        big.length ? el('p', { class: 'ep-sub' }, 'Busiest ' + Us + ' (' + W_SHORT[EP.win] + ', hunters a year): ', ...big.slice(0, 5).flatMap((x, i) => [i ? ', ' : '', el('a', { href: unitHref(x.unit), text: uname(x.unit) }), ' ' + comma(x.hunters) + (allH ? ' (' + pct(x.hunters / allH) + ')' : '')]), '. Every ' + lu + ' is in the table below.') : null);
      const top5 = rows.slice(0, topN);
      kTopSum.textContent = 'Show the top ' + topN;
      const more = rows.length > 5 ? el('button', { type: 'button', class: 'ep-colbtn ep-topmore', text: topN === 5 ? 'Show more (top ' + Math.min(10, rows.length) + ')' : 'Show top 5' }) : null;
      if (more) more.addEventListener('click', (e) => { e.preventDefault(); topN = topN === 5 ? 10 : 5; redraw(); kTopD.open = true; });
      kTopB.replaceChildren(top5.length ? el('ol', { class: 'ep-ktop' }, ...top5.map((x) => {
        const a = el('a', { href: unitHref(x.unit), text: uname(x.unit) });
        const li = el('li', { class: x.unit === EP.sel ? 'on' : null }, a, el('b', { text: ' ' + (k === 'quiet' ? fmt('density', x.pubDensity) + '/sq mi' : fmt(k, x[k])) }),
          el('div', { class: 'ep-sub', text: [x.zone && DRAW ? x.zone : x.name, pct(x.success, '.1%') + ' success', comma(x.hunters) + ' hunters/yr', pct(x.publicShare) + ' public'].filter(Boolean).join(' · ') }));
        return li;
      })) : el('p', { class: 'ep-sub', text: 'No ' + lu + ' matches these filters.' }), more,
      el('p', { class: 'ep-sub', text: 'Ranked by ' + label(k).toLowerCase() + ' among ' + Us + ' with 25+ hunters a year. Tap a name for its page.' }));
    }
    kTopL.textContent = 'Top ' + U + ': ' + label(k);
    if (t) {
      kTop.textContent = U + ' ' + t.unit + ' · ' + fmt(k, t[k]);
      kTopS.textContent = [t.name, DRAW ? t.zone + ' ' + Z : t.area, pct(t.success, '.1%') + ' success', pct(t.publicShare) + ' public'].filter(Boolean).join(' · ');
    } else { kTop.textContent = '—'; kTopS.textContent = 'No ' + lu + ' matches these filters.'; }
    const r = selRow();
    if (r) {
      kSel.textContent = U + ' ' + r.unit + ' · ' + pct(r.success, '.1%');
      kSelA.href = unitHref(r.unit); kSelA.textContent = 'Open the ' + U + ' ' + r.unit + ' page';
      kSelS.textContent = (DRAW ? [r.zone, ODDS() ? pct(r['draw_' + EP.tag]) + ' ' + EP.tag + ' draw' : resTag(r, EP.tag)] : [r.name, hasLegal ? (r.legal || 'no ' + C.regYear + ' season') : ''])
        .concat([HAS6 ? pct(r.sixSucc, '.1%') + ' ' + TROPHY_LC + ' per hunter' : pct(r.bullSucc, '.1%') + ' ' + SP.males + ' per hunter', comma(r.hunters) + ' hunters/yr']).filter(Boolean).join(' · ');
    } else { kSel.textContent = U + ' ' + EP.sel + ': no ' + M + ' data'; kSelS.textContent = '—'; }

    const n = shown().length;
    unitSum.textContent = n + ' ' + (n === 1 ? U : Us) + ' shown';
    unitCount.textContent = n + ' ' + (n === 1 ? U : Us) + ' shown for ' + M + ', ' + W_SHORT[EP.win] + (EP.tag && !DRAW ? ', ' + EP.tag : '') + (EP.zone ? ', in ' + EP.zone : '') + (EP.max ? ', with no more than ' + comma(EP.max) + ' hunters a year.' : '.') + ' ' + cap(Us) + ' averaging under ' + RELIABLE + ' hunters a year sort to the bottom, since a few lucky hunters can make their numbers look great.' + (EP.sort === 'fit' ? ' Priority match: each thing you picked is scored 0–100 against the other ' + Us + ' (100 = best), and the scores are averaged.' : '') + (EP.sort === 'quiet' || EP.pri.includes('q') || (!EP.pri && !ODDS()) ? ' Low pressure counts hunters for this weapon per square mile of public land.' : '');
    intro.textContent = RES() ? C.residentIntro : C.intro;
    if (tagLbl) tagLbl.querySelector('.ep-lbl').textContent = RES() ? 'Tag' : C.tagLabel;
    fillSort();
    mapTitle.textContent = 'Map: ' + label(k) + (ODDS() && /^(draw|combo)/.test(k) ? ' (' + EP.tag + ' tag)' : '') + ', ' + M + ', ' + W_SHORT[EP.win];
    trendTitle.textContent = uname(EP.sel) + (r && where_(r) ? ' (' + where_(r) + ')' : '') + ', ' + M + ' year by year ' + FIRST + '–' + LAST;
  }

  function drawTables() {
    buildHeads();
    const uc = visible('unit');
    uBody.replaceChildren(...shown().map((r) => {
      const tr = el('tr', { class: r.unit === EP.sel ? 'sel' : null });
      uc.forEach((c, i) => {
        if (i === 0) { const a = el('a', { href: unitHref(r.unit), class: 'ep-unitlink', text: c.v(r), title: 'Open the ' + lu + ' page' }); a.addEventListener('click', (e) => e.stopPropagation()); return tr.append(el('td', { class: 'l nowrap' }, starBtn(unitItem(r.unit), true), a)); }
        tr.append(c.flag ? flagCell(c.flag, r[c.f]) : c.tw != null ? trophyCell(c, r) : el('td', { class: c.l ? 'l' : null, text: c.v(r) }));
      });
      tr.addEventListener('click', () => select(r.unit));
      return tr;
    }));
    const zc = visible('zone');
    const zr = sortRows(zoneStats.filter((r) => r.win === EP.win && r.method === EP.method && (DRAW || !EP.tag || r.area === EP.tag) && (!EP.zone || r.zone === EP.zone) && r.hunters > 0),
      EP.zsort === 'units' ? 'zone' : EP.zsort, EP.zdir);
    zBody.replaceChildren(...zr.map((r) => {
      const tr = el('tr', { class: r.zone === EP.zone ? 'sel' : null });
      zc.forEach((c) => tr.append(c.flag ? flagCell(c.flag, r[c.f]) : c.tw === false ? trophyCell(c, r) : el('td', { class: c.l ? 'l' : null, text: c.v(r) })));
      tr.addEventListener('click', () => { EP.zone = EP.zone === r.zone ? '' : r.zone; redraw(); });
      return tr;
    }));
  }

  const tipAt = (tip, ev, box, dy) => {
    const [px, py] = d3.pointer(ev, box); const tw = tip.node().offsetWidth;
    tip.style('left', Math.max(0, Math.min(px + 12, box.clientWidth - tw)) + 'px').style('top', Math.max(0, py - dy) + 'px');
  };
  const rowTip = (tip, r, k) => {
    tip.append('div').append('b').text(uname(r.unit) + (where_(r) ? ' · ' + where_(r) : ''));
    if (k) tip.append('div').text(label(k) + ': ' + fmt(k, r[k]));
    tip.append('div').text('Success ' + pct(r.success, '.1%') + (ODDS() ? ' · ' + EP.tag + ' draw ' + pct(r['draw_' + EP.tag]) : RES() ? ' · ' + resTag(r, EP.tag) : ''));
    tip.append('div').text([DRAW ? MALES + ' ' + SP.trophy + ' ' + pct(r.six) : hasLegal ? (r.legal || 'No ' + C.regYear + ' general season') : '', comma(r.hunters) + ' hunters/yr'].filter(Boolean).join(' · '));
  };

  function drawMap() {
    const k = mapKey(), rows = shown();
    const by = new Map(rows.map((r) => [r.unit, r]));
    const all = new Map(unitStats.filter((r) => r.win === EP.win && r.method === EP.method).map((r) => [r.unit, r]));
    const feats0 = S.geo.features;
    const vals = rows.filter((r) => r.hunters >= 25).map((r) => r[k]).filter((v) => v != null);
    const max = d3.max(vals) || d3.max(rows, (r) => r[k]) || 1;
    const css = getComputedStyle(document.documentElement);
    const stops = [1, 2, 3, 4, 5].map((i, n) => css.getPropertyValue('--map-' + i).trim() || ['#EEF3E0', '#BCD8A4', '#6FA77E', '#2C6B52', '#0F3A2C'][n]);
    const ramp = d3.interpolateRgbBasis(stops);
    const color = d3.scaleSequential(ramp).domain([0, max]).clamp(true);
    const darkFill = (v) => v != null && d3.lab(color(v)).l < 55;
    const top = rows.filter((r) => r[k] != null && r.hunters >= 25).sort((a, b) => b[k] - a[k]).slice(0, 5).map((r) => r.unit);
    const W = Math.max(280, mapBox.clientWidth);
    const [[x0, y0], [x1, y1]] = d3.geoBounds(S.geo);
    const proj = d3.geoConicConformal().parallels([y0 + (y1 - y0) / 6, y1 - (y1 - y0) / 6]).rotate([-(x0 + x1) / 2, 0]);
    proj.fitWidth(W - 12, S.geo);
    let mh = d3.geoPath(proj).bounds(S.geo)[1][1];
    if (mh > 820) { proj.fitExtent([[6, 6], [W - 6, 826]], S.geo); mh = 826; }
    // Key rows above the color bar: migration dots and draw-only units, one row each.
    const keyRows = (MIG && feats0.some((f) => { const m = migOf(f.properties.unit); return m && (m.winter > 0 || m.corridor > 0); }) ? 1 : 0)
      + (feats0.some((f) => !all.has(f.properties.unit) && drawOnly(f.properties.unit)) ? 1 : 0);
    const H = Math.ceil(mh) + 52 + keyRows * 22;
    const path = d3.geoPath(proj);
    mapBox.replaceChildren();
    const svg = d3.select(mapBox).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img')
      .attr('aria-label', `Map of ${C.name} ${Us} shaded by ${label(k)} for ${MNAME[EP.method]}, ${W_SHORT[EP.win]}. Top ${Us}: ${top.join(', ') || 'none'}.`);
    const tip = d3.select(mapBox).append('div').attr('class', 'ep-tip').style('display', 'none');
    const feats = S.geo.features;
    const did = 'ep-dots-' + code;
    const dp = svg.append('defs').append('pattern').attr('id', did).attr('patternUnits', 'userSpaceOnUse').attr('width', 6).attr('height', 6);
    dp.append('rect').attr('width', 6).attr('height', 6).style('fill', 'var(--map-empty)');
    dp.append('circle').attr('cx', 3).attr('cy', 3).attr('r', 1.3).style('fill', 'var(--blaze)').style('opacity', 0.75);
    svg.append('g').selectAll('path').data(feats).join('path').attr('d', path)
      .style('fill', (f) => { const r = by.get(f.properties.unit); return r && r[k] != null ? color(r[k]) : !all.has(f.properties.unit) && drawOnly(f.properties.unit) ? `url(#${did})` : 'var(--map-empty)'; })
      .style('stroke', 'var(--color-panel)').style('stroke-width', 0.8).style('cursor', (f) => all.has(f.properties.unit) || drawOnly(f.properties.unit) ? 'pointer' : 'default')
      .on('pointerenter pointermove', (ev, f) => {
        const u = f.properties.unit, r = by.get(u) || all.get(u);
        tip.style('display', null).html('');
        if (!r) {
          tip.append('div').append('b').text(uname(u));
          if (drawOnly(u)) { tip.append('div').text(drawOnlyLine(u)); tip.append('div').attr('class', 'ep-tiphint').text('Click to see its ' + (REGS.drawWord || 'draw hunt').toLowerCase() + 's'); }
          else tip.append('div').text('No general ' + MNAME[EP.method] + ' season data');
        }
        else {
          rowTip(tip, r, k);
          if (!by.has(u)) tip.append('div').text('Filtered out by your current filters');
          if (cowFlag(r.cowShare)) tip.append('div').attr('class', 'ep-cow').text('⚑ ' + FEMALES + ' were ' + pct(r.cowShare) + ' of ' + SP.plural + ' taken');
          tip.append('div').attr('class', pubFlag(r.publicShare) ? 'ep-pub' : null).text((pubFlag(r.publicShare) ? '⚑ ' : '') + 'Public land ' + pct(r.publicShare) + (r.stateShare ? ' (' + pct(r.fedShare) + ' federal, ' + pct(r.stateShare) + ' state)' : ''));
          if (hasNrDraw) tip.append('div').text('NR draw: regular ' + (r.nrReg == null ? 'no tag' : pct(r.nrReg)) + ', whitetail ' + (r.nrWt == null ? 'no tag' : pct(r.nrWt)));
          const fl = REGS && REGS.units[u] ? REGS.units[u].flags || [] : [];
          if (fl.length) tip.append('div').attr('class', 'ep-cow').text('⚠ ' + fl.map((f) => f.t).join(' · '));
          if (migOf(u)) tip.append('div').attr('class', 'ep-migtip').text('Migration: ' + migLine(u));
          if (TROPHY10.has(u) && TROPHY10.get(u).top) tip.append('div').text('🏆 Top 10% for ' + SP.trophy + ' ' + SP.males + ', ' + T10_YEARS);
          if (FIRE && fireOf(u).forage >= 0.05) tip.append('div').text('🔥 ' + pct(fireOf(u).forage) + ' burned ' + fspan('forage') + ' (the forage years)');
          if (RECU[u]) tip.append('div').text('📖 ' + RECU[u].map((x) => x.county + ' County: ' + (x.py || x.bc ? recShort(x) : 'B&C top trophy county for ' + x.category)).join('; '));
          tip.append('div').attr('class', 'ep-tiphint').text('Click for the ' + lu + ' page');
        }
        tipAt(tip, ev, mapBox, 90);
      })
      .on('pointerleave', () => tip.style('display', 'none'))
      .on('click', (ev, f) => { const u = f.properties.unit; if (all.has(u)) openUnit(u); else if (drawOnly(u)) location.href = unitHref(u) + '&h=d'; });
    const hid = 'ep-hatch-' + code;
    const hp = svg.append('defs').append('pattern').attr('id', hid).attr('patternUnits', 'userSpaceOnUse').attr('width', 7).attr('height', 7).attr('patternTransform', 'rotate(45)');
    hp.append('line').attr('x1', 0).attr('y1', 0).attr('x2', 0).attr('y2', 7).style('stroke', 'var(--color-bad)').style('stroke-width', 1.6);
    svg.append('g').selectAll('path').data(feats.filter((f) => pubFlag((unitInfo.get(f.properties.unit) || {}).publicShare) && all.has(f.properties.unit))).join('path')
      .attr('d', path).style('fill', `url(#${hid})`).style('opacity', 0.4).style('pointer-events', 'none');
    if (S.split) svg.append('path').datum(S.split).attr('d', path).style('fill', 'none').style('stroke', 'var(--color-fg)').style('stroke-width', 1.4).style('stroke-opacity', 0.55).style('pointer-events', 'none');
    svg.append('g').selectAll('path').data(feats.filter((f) => top.includes(f.properties.unit))).join('path')
      .attr('d', path).style('fill', 'none').style('stroke', 'var(--blaze)').style('stroke-width', 3).style('stroke-linejoin', 'round').style('pointer-events', 'none');
    svg.append('g').selectAll('path').data(feats.filter((f) => f.properties.unit === EP.sel)).join('path')
      .attr('d', path).style('fill', 'none').style('stroke', 'var(--color-fg)').style('stroke-width', 2.5).style('stroke-dasharray', '5 3').style('pointer-events', 'none');
    if (MIG) svg.append('g').selectAll('circle').data(feats.filter((f) => { const m = migOf(f.properties.unit); return m && (m.winter > 0 || m.corridor > 0) && by.has(f.properties.unit); })).join('circle')
      .attr('transform', (f) => { const c = path.centroid(f); return isNaN(c[0]) ? 'translate(-99,-99)' : `translate(${c[0]},${c[1] + 9})`; })
      .attr('r', W >= 700 ? 3.5 : 2.5).style('fill', 'var(--mig)').style('stroke', '#fff').style('stroke-width', 1).style('pointer-events', 'none');
    // Unit numbers on the map, on phones too: top 5 and the selected unit first, then biggest first,
    // skipping any label that would overlap one already placed.
    {
      const fs = W >= 700 ? 10 : W >= 420 ? 9 : 8;
      const order = feats.map((f) => ({ f, u: f.properties.unit, c: path.centroid(f), a: path.area(f) })).filter((x) => !isNaN(x.c[0]))
        .sort((a, b) => (top.includes(b.u) - top.includes(a.u)) || ((b.u === EP.sel) - (a.u === EP.sel)) || b.a - a.a);
      const placed = [];
      const keep = order.filter((x) => {
        const w = x.u.length * fs * 0.62 + 3, h = fs + 2, r = [x.c[0] - w / 2, x.c[1] - h / 2, x.c[0] + w / 2, x.c[1] + h / 2];
        if (!top.includes(x.u) && x.a < w * h * 1.2) return false;   // unit too small for its number
        if (placed.some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1])) return false;
        placed.push(r);
        return true;
      });
      svg.append('g').attr('class', 'ep-unitlabels').selectAll('text').data(keep).join('text')
        .attr('transform', (x) => `translate(${x.c[0]},${x.c[1]})`)
        .attr('text-anchor', 'middle').attr('dy', '0.35em')
        .style('font-size', fs + 'px').style('font-weight', (x) => top.includes(x.u) || x.u === EP.sel ? 700 : 600)
        .style('fill', 'var(--color-fg)').style('stroke', 'var(--color-panel)').style('stroke-width', 2.4).style('stroke-linejoin', 'round').style('paint-order', 'stroke')
        .style('pointer-events', 'none')
        .text((x) => x.u);
    }
    const lw = Math.min(260, W - 110), lx = 10, ly = H - 30;
    const gid = 'ep-grad-' + code;
    const grad = svg.append('defs').append('linearGradient').attr('id', gid);
    d3.range(0, 1.01, 0.1).forEach((t) => grad.append('stop').attr('offset', t * 100 + '%').attr('stop-color', color(t * max)));
    svg.append('rect').attr('x', lx).attr('y', ly).attr('width', lw).attr('height', 10).attr('rx', 2).style('fill', `url(#${gid})`);
    svg.append('rect').attr('x', lx + lw + 14).attr('y', ly - 1).attr('width', 18).attr('height', 12).attr('rx', 2).style('fill', 'none').style('stroke', 'var(--blaze)').style('stroke-width', 3);
    svg.append('text').attr('x', lx + lw + 38).attr('y', ly + 9).text('Top 5');

    const nDraw = feats.filter((f) => !all.has(f.properties.unit) && drawOnly(f.properties.unit)).length;
    let ky = ly - 22;
    if (MIG && keyRows - (nDraw ? 1 : 0) > 0) {
      svg.append('circle').attr('cx', lx + 9).attr('cy', ky + 6).attr('r', 4).style('fill', 'var(--mig)').style('stroke', '#fff');
      svg.append('text').attr('x', lx + 24).attr('y', ky + 10).text(W >= 520 ? cap(MIG.species) + ' migration habitat (' + MIGBY() + ' winter range or corridors)' : cap(MIG.species) + ' migration habitat (' + MIGBY() + ')');
      ky -= 22;
    }
    if (nDraw) {
      const dy = ky;
      svg.append('rect').attr('x', lx).attr('y', dy).attr('width', 18).attr('height', 12).attr('rx', 2).style('fill', `url(#${did})`).style('stroke', 'var(--color-border, #999)');
      svg.append('text').attr('x', lx + 24).attr('y', dy + 10).text('No general season: ' + (REGS.drawWord || 'draw hunt').toLowerCase() + 's only');
    }
    svg.append('text').attr('x', lx).attr('y', ly + 24).text(fmt(k, 0));
    svg.append('text').attr('x', lx + lw).attr('y', ly + 24).attr('text-anchor', 'end').text(fmt(k, max));
    svg.append('text').attr('x', lx + lw / 2).attr('y', ly + 24).attr('text-anchor', 'middle').text(label(k));
  }

  function drawScatter() {
    const xk = ODDS() ? 'draw_' + EP.tag : 'hunters';
    scatTitle.textContent = ODDS() ? 'Success vs. draw odds' : 'Success vs. hunting pressure';
    scatCap.textContent = ODDS() ? 'Each dot is a ' + lu + '. Higher means more ' + SP.plural + ' taken per hunter with this weapon; further right means an easier nonresident tag to draw (' + C.drawYear + ' draw, ' + Z + '-wide). Bigger dots have more hunters. ' + cap(Zs) + ' with no tag of the kind picked are left off. Tiny ' + Us + ' whose success runs off the top sit on the top edge as hollow dots. Tap a dot to see its trend.'
      : 'Each dot is a ' + lu + '. Higher means more ' + SP.plural + ' taken per hunter with this weapon; further right means more hunters a year, so more company in the woods. Bigger dots took more ' + SP.plural + '. The scale is logarithmic so small and crowded ' + Us + ' both fit. Tiny ' + Us + ' whose success runs off the top sit on the top edge as hollow dots. Tap a dot to see its trend.';
    const pts = shown().filter((r) => r.success != null && r[xk] != null);
    const W = Math.max(280, scatBox.clientWidth), H = 350, m = { t: 26, r: 18, b: 42, l: 48 };
    const x = ODDS() ? d3.scaleLinear().domain([0, 1.05]).nice().range([m.l, W - m.r])
      : d3.scaleLog().domain([Math.max(1, d3.min(pts, (d) => d.hunters) || 1), Math.max(10, d3.max(pts, (d) => d.hunters) || 10) * 1.15]).range([m.l, W - m.r]).clamp(true);
    // Top of the chart: 10% above the highest unit with 25+ hunters a year. Tiny units above that are pinned to the top edge.
    const solid = pts.filter((d) => d.hunters >= 25);
    const yTop = (d3.max(solid.length ? solid : pts, (d) => d.success) || 0.1) * 1.1;
    const y = d3.scaleLinear().domain([0, yTop]).range([H - m.b, m.t]);
    const yc = (v) => y(Math.min(v, yTop));
    const over = (d) => d.success > yTop;
    const sizeKey = ODDS() ? 'hunters' : 'elk';
    const rs = d3.scaleSqrt().domain([0, d3.max(pts, (d) => d[sizeKey]) || 1]).range([3, 16]);
    scatBox.replaceChildren();
    const svg = d3.select(scatBox).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img')
      .attr('aria-label', `Scatter of ${pts.length} ${Us}: ${MNAME[EP.method]} success against ${ODDS() ? 'draw odds' : 'hunters per year'}, ${W_SHORT[EP.win]}.`);
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(ODDS() ? d3.axisBottom(x).ticks(W < 420 ? 4 : 6).tickFormat(d3.format('.0%')) : d3.axisBottom(x).ticks(W < 420 ? 3 : 5, '~s'))
      .call((g) => g.selectAll('line,path').style('stroke', 'var(--cds-chart-axis)'));
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(5).tickFormat(d3.format('.0%')).tickSize(-(W - m.l - m.r)))
      .call((g) => g.select('.domain').remove()).call((g) => g.selectAll('line').style('stroke', 'var(--cds-chart-grid)'));
    svg.append('text').attr('x', W - m.r).attr('y', H - 6).attr('text-anchor', 'end').text(ODDS() ? 'Draw odds, nonresident ' + EP.tag + ' tag →' : 'Hunters per year (log scale) →');
    svg.append('text').attr('x', 4).attr('y', 12).text('Success ↑');
    if (!pts.length) { svg.append('text').attr('x', W / 2).attr('y', H / 2).attr('text-anchor', 'middle').text('No ' + Us + ' match these filters.'); return; }
    const tip = d3.select(scatBox).append('div').attr('class', 'ep-tip').style('display', 'none');
    svg.append('g').selectAll('circle').data(pts.slice().sort((a, b) => b.hunters - a.hunters)).join('circle')
      .attr('cx', (d) => x(d[xk])).attr('cy', (d) => yc(d.success)).attr('r', (d) => over(d) ? 4 : rs(d[sizeKey]))
      .style('fill', (d) => over(d) ? 'var(--color-panel)' : d.unit === EP.sel ? 'var(--series-2)' : 'var(--series-1)').style('fill-opacity', (d) => over(d) ? 1 : d.unit === EP.sel ? 0.95 : 0.55)
      .style('stroke', (d) => over(d) ? 'var(--series-1)' : d.unit === EP.sel ? 'var(--color-fg)' : 'var(--color-bg)').style('stroke-width', (d) => over(d) || d.unit === EP.sel ? 2 : 1).style('cursor', 'pointer')
      .on('pointerenter pointermove', (ev, d) => { tip.style('display', null).html(''); rowTip(tip, d); tipAt(tip, ev, scatBox, 60); })
      .on('pointerleave', () => tip.style('display', 'none')).on('click', (ev, d) => select(d.unit));
    const big = pts.filter((d) => d.hunters >= 25);
    const lab = big.slice().sort((a, b) => (b[ODDS() ? 'combo_' + EP.tag : 'sixSucc'] || 0) - (a[ODDS() ? 'combo_' + EP.tag : 'sixSucc'] || 0)).slice(0, 5).map((d) => d.unit);
    big.slice().sort((a, b) => b.success - a.success).slice(0, 3).forEach((d) => { if (!lab.includes(d.unit)) lab.push(d.unit); });
    if (!lab.includes(EP.sel)) lab.push(EP.sel);
    svg.append('g').selectAll('text').data(pts.filter((d) => lab.includes(d.unit))).join('text')
      .attr('x', (d) => x(d[xk]) + rs(d[sizeKey]) + 3).attr('y', (d) => yc(d.success) + 4)
      .attr('text-anchor', (d) => x(d[xk]) > W - 60 ? 'end' : 'start').attr('dx', (d) => x(d[xk]) > W - 60 ? -2 * rs(d[sizeKey]) - 6 : 0)
      .style('fill', 'var(--color-fg)').style('pointer-events', 'none').text((d) => d.unit);
  }

  function drawTrend() {
    const all = harvest.filter((d) => d.unit === EP.sel && d.method === EP.method);
    trendBox.replaceChildren();
    if (!all.length) { trendBox.textContent = 'No ' + MNAME[EP.method] + ' reports for this ' + lu + '.'; return; }
    const years = d3.range(FIRST, LAST + 1);
    const by = new Map(all.map((d) => [d.year, d]));
    const bulls6 = (d) => d.sixPct != null && d.antlered != null ? d.antlered * d.sixPct / 100 : null;
    const roll = years.map((yr) => {
      const ys = [yr - 2, yr - 1, yr].map((y) => by.get(y)).filter(Boolean);
      const h = d3.sum(ys, (d) => d.hunters), e = d3.sum(ys, (d) => d.harvest);
      const bs = ys.filter((d) => bulls6(d) != null), b = d3.sum(bs, (d) => d.antlered);
      return { year: yr, success: ys.length >= 2 && h >= 30 ? e / h : null, sixShare: bs.length >= 2 && b >= 10 ? d3.sum(bs, bulls6) / b : null };
    });
    const yr = years.map((y) => {
      const d = by.get(y);
      if (!d) return { year: y };
      const b = d.antlered;
      return { year: y, success: d.hunters ? d.harvest / d.hunters : null, sixShare: bulls6(d) != null && b >= 10 ? bulls6(d) / b : null, thin: bulls6(d) != null && b > 0 && b < 10 };
    });
    const ref = new Map(years.map((y) => [y, stateYear.get(EP.method + '|' + y)]).filter(([, s]) => s && s.hunters).map(([y, s]) => [y, s.harvest / s.hunters]));
    const W = Math.max(280, trendBox.clientWidth), PH = 150, gap = 52, BH = 54, m = { t: 22, r: 16, b: 26, l: 44 };
    const P2 = HAS6 ? PH + gap : 0;   // the trophy panel, when the agency reports antler points
    const H = m.t + PH + gap + P2 + BH + m.b;
    const x = d3.scalePoint().domain(years).range([m.l, W - m.r]).padding(0.3);
    const svg = d3.select(trendBox).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img')
      .attr('aria-label', `${uname(EP.sel)}: ${MNAME[EP.method]} success, share of ' + SP.males + ' with ' + SP.trophyPts + ' and hunters each year, ${FIRST} to ${LAST}, with three-season averages.`);
    const tip = d3.select(trendBox).append('div').attr('class', 'ep-tip').style('display', 'none');
    const xAxis = (top) => svg.append('g').attr('transform', `translate(0,${top})`).call(d3.axisBottom(x).tickValues(W < 760 ? years.filter((v) => v % 2 === 0) : years).tickFormat((v) => W < 1000 ? "'" + String(v).slice(2) : v))
      .call((g) => g.selectAll('line,path').style('stroke', 'var(--cds-chart-axis)'));
    const panel = (top, k, title, color, ymin, refMap) => {
      const pts = yr.filter((d) => d[k] != null), rl = roll.filter((d) => d[k] != null);
      const refPts = refMap ? [...refMap].map(([y, v]) => ({ year: y, v })) : [];
      const y = d3.scaleLinear().domain([0, Math.max(0.02, d3.max(pts, (d) => d[k]) || 0, d3.max(rl, (d) => d[k]) || 0, d3.max(refPts, (d) => d.v) || 0) * 1.1]).range([top + PH, top]);
      svg.append('text').attr('x', m.l).attr('y', top - 8).style('fill', 'var(--color-fg)').text(title);
      svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(y).ticks(4).tickFormat(d3.format('.0%')).tickSize(-(W - m.l - m.r)))
        .call((g) => g.select('.domain').remove()).call((g) => g.selectAll('line').style('stroke', 'var(--cds-chart-grid)'));
      xAxis(top + PH);
      if (refPts.length) svg.append('path').datum(refPts).attr('d', d3.line().x((d) => x(d.year)).y((d) => y(d.v)))
        .style('fill', 'none').style('stroke', 'var(--color-fg-muted)').style('stroke-width', 1.2).style('stroke-dasharray', '4 3');
      svg.append('path').datum(roll).attr('d', d3.line().defined((d) => d[k] != null).x((d) => x(d.year)).y((d) => y(d[k])))
        .style('fill', 'none').style('stroke', color).style('stroke-width', 2.5);
      svg.append('g').selectAll('circle').data(pts).join('circle').attr('cx', (d) => x(d.year)).attr('cy', (d) => y(d[k])).attr('r', 3.5)
        .style('fill', color).style('fill-opacity', 0.35);
      if (k === 'sixShare') svg.append('g').selectAll('circle').data(yr.filter((d) => d.thin)).join('circle').attr('cx', (d) => x(d.year)).attr('cy', top + PH - 4).attr('r', 2.5)
        .style('fill', 'none').style('stroke', 'var(--color-fg-muted)');
      const last = rl[rl.length - 1];
      if (last && W >= 420) svg.append('text').attr('x', x(last.year)).attr('y', y(last[k]) - 9).attr('text-anchor', 'end').style('fill', 'var(--color-fg)').text(d3.format('.0%')(last[k]));
    };
    panel(m.t, 'success', W < 640 ? 'Success (dashed = statewide)' : 'Success: dots = each season, line = 3-season average, dashed = statewide', 'var(--series-1)', 0.1, ref);
    if (HAS6) panel(m.t + PH + gap, 'sixShare', W < 640 ? MALES + ' with ' + SP.trophy + ' points' : MALES + ' with ' + SP.trophy + ' points: dots = seasons with 10+ ' + SP.males + ', line = 3-season average', 'var(--series-2)', 0.3);
    const bt = m.t + PH + gap + P2;
    const hb = d3.scaleLinear().domain([0, d3.max(all, (d) => d.hunters) || 1]).nice().range([bt + BH, bt]);
    svg.append('text').attr('x', m.l).attr('y', bt - 8).style('fill', 'var(--color-fg)').text('Hunters each season');
    svg.append('g').attr('transform', `translate(${m.l},0)`).call(d3.axisLeft(hb).ticks(2).tickFormat(d3.format('~s')).tickSize(-(W - m.l - m.r)))
      .call((g) => g.select('.domain').remove()).call((g) => g.selectAll('line').style('stroke', 'var(--cds-chart-grid)'));
    xAxis(bt + BH);
    const bw = Math.max(2, Math.min(18, (W - m.l - m.r) / years.length - 4));
    svg.append('g').selectAll('rect').data(all.filter((d) => d.year >= FIRST && d.hunters)).join('rect')
      .attr('x', (d) => x(d.year) - bw / 2).attr('width', bw).attr('y', (d) => hb(d.hunters)).attr('height', (d) => bt + BH - hb(d.hunters))
      .style('fill', 'var(--color-fg-muted)').style('fill-opacity', 0.45);
    svg.append('g').selectAll('rect').data(years).join('rect').attr('x', (y) => x(y) - x.step() / 2).attr('width', x.step()).attr('y', m.t).attr('height', H - m.t - m.b)
      .style('fill', 'transparent').style('cursor', 'crosshair')
      .on('pointerenter pointermove', (ev, y) => {
        const d = by.get(y), r = roll.find((q) => q.year === y);
        tip.style('display', null).html('');
        tip.append('div').append('b').text(y + ' · ' + U + ' ' + EP.sel);
        if (!d) tip.append('div').text('No report this year');
        else {
          tip.append('div').text('Success ' + pct(d.hunters ? d.harvest / d.hunters : null, '.1%') + ' (' + d.harvest + ' ' + SP.plural + ' / ' + comma(d.hunters) + ' hunters)');
          if (bulls6(d) != null) tip.append('div').text(Math.round(bulls6(d)) + ' of ' + d.antlered + ' ' + SP.males + ' had ' + SP.trophy + ' points' + (d.antlered < 10 ? ' (too few to chart)' : ''));
          else if (d.antlered != null) tip.append('div').text(d.antlered + ' ' + SP.males + ' · no point breakdown');
        }
        if (r && (r.success != null || r.sixShare != null)) tip.append('div').text('3-season avg: ' + pct(r.success, '.1%') + ' success' + (r.sixShare != null ? ' · ' + pct(r.sixShare) + ' 6+' : ''));
        if (ref.has(y)) tip.append('div').text('Statewide ' + MNAME[EP.method] + ': ' + pct(ref.get(y), '.1%'));
        tipAt(tip, ev, trendBox, 80);
      })
      .on('pointerleave', () => tip.style('display', 'none'));
  }


  // ---------- unit page: one unit in depth (site/<state>/<species>/unit/#u=...) ----------
  const VIEW = root.getAttribute('data-view') || 'planner';
  const hashFor = (u) => { const h = new URLSearchParams(); h.set('u', u); h.set('w', EP.method); h.set('y', EP.win); if (DRAW) { h.set('t', EP.tag); h.set('r', EP.res); } if (EP.mode === 'd') h.set('h', 'd'); return h.toString(); };
  const unitHref = (u) => (VIEW === 'unit' ? '' : 'unit/') + '#' + hashFor(u);
  const openUnit = (u) => { location.href = unitHref(u); };
  const U_ = {};
  const rankOf = (r, k) => {
    if (!r || r[k] == null || r.hunters < 25) return null;
    const pool_ = unitStats.filter((x) => x.method === r.method && x.win === r.win && x.hunters >= 25 && x[k] != null);
    return { rank: 1 + pool_.filter((x) => x[k] > r[k]).length, of: pool_.length };
  };
  const rankText = (rk) => rk ? '#' + rk.rank + ' of ' + rk.of + ' ' + Us : 'Too few hunters to rank';
  function buildUnitPage() {
    U_.title = el('h1');
    U_.sub = el('p', { class: 'ep-take' });
    U_.tabs = el('nav', { class: 'ep-sptabs', 'aria-label': 'This ' + lu + ' for other species' });
    U_.back = el('a', { href: '../' });
    root.replaceChildren(...[
      el('header', { class: 'band' }, el('p', { class: 'ep-crumb' }, el('a', { href: '/', text: 'Big Game Planner' }), ' / ', el('a', { href: '/#species=' + SP.key, text: C.name }), ' / ', U_.back, U_.crumbUnit = el('span'), slLink()), U_.title, U_.star = el('div', { class: 'ep-starrow' }), U_.tabs, U_.sub, U_.flags = el('div', { class: 'ep-flags' })),
      el('div', { class: 'ep-controls' },
        ctl(C.methodWord || 'Weapon', seg('method', C.weapons.map((w) => [w.key, w.label]), EP.method, C.methodWord || 'Weapon')),
        ctl('Averaging window', seg('win', WINOPTS, EP.win, 'Averaging window')),
        DRAW && !NOTAG ? ctl('Draw odds for', seg('tag', tagOpts, EP.tag, 'Draw odds for')) : null,
        DRAW && C.residency ? resSwitch() : null),
      U_.kpis = el('div', { class: 'ep-kpis' }),
      el('section', { class: 'ep-card' }, U_.mapTitle = el('h2'), el('p', { class: 'ep-cap', text: window.L ? 'The ' + lu + ' is outlined in orange; neighboring ' + Us + ' in white. Drag to pan, pinch or use + and − to zoom, and click a neighbor to open its page. Use the layer button at the top right to switch to topo or turn on public land by agency (BLM data; state and private land show uncolored). Satellite photos are USGS aerial imagery.' + (MIG ? ' The migration layer (same button) shows ' + MIGBY() + '-mapped ' + MIG.species + ' winter range, migration corridors and stopovers.' : '') + (FIRE ? ' The wildfire layer shows fires since ' + FIRE.first + ', colored by age.' : '') + (SNOW ? ' The snow layer shows typical snow depth for a given week; slide to change the week.' : '') + (WATER ? ' The springs layer shows every spring and seep on USGS maps and places named a wallow: mapped water only, some dry up by late summer, and how thoroughly springs were mapped varies from one area to the next.' : '') + ' ' + cap(U) + ' lines are simplified, so check exact boundaries in the regulations.' : 'The ' + lu + ' is outlined in orange. Neighboring ' + Us + ' are shaded by success for the same weapon and window, ' + SHADE + ' green being better. Tap a neighbor to open its page.' }), U_.map = el('div', { class: 'ep-map ep-umap' }), U_.dl = el('p', { class: 'ep-dlrow' })),
      MIG ? (U_.mig = el('section', { class: 'ep-card ep-migcard' })) : null,
      FIRE ? (U_.fire = el('section', { class: 'ep-card' })) : null,
      RANGE ? (U_.range = el('section', { class: 'ep-card' })) : null,
      SNOW ? (U_.snow = el('section', { class: 'ep-card' })) : null,
      LAND && LAND.accessYes ? (U_.access = el('section', { class: 'ep-card' })) : null,
      el('section', { class: 'ep-card' }, el('h2', { text: C.methodWord ? 'Residents and nonresidents' : 'Every weapon' }), U_.wcap = el('p', { class: 'ep-cap' }), el('div', { class: 'ep-tablewrap' }, U_.wtable = el('table', { 'aria-label': 'This ' + lu + ' by weapon' }))),
      el('section', { class: 'ep-card' }, trendTitle, el('p', { class: 'ep-cap', text: 'Single seasons for one ' + lu + ' are built from a handful of hunters and animals, so they jump around. The bold line pools three seasons; the faint dots are single seasons. Point anywhere on the chart for that year\'s counts.' }), trendBox),
      U_.rules = el('section', { class: 'ep-card' }),
      el('p', { class: 'ep-foot', text: 'Data built ' + S.built + '. ' + C.foot })].filter(Boolean));
    fetch('/data/nav.json?v=' + Date.now().toString(36).slice(0, -3)).then((r) => r.json()).then((nav) => {
      const st = nav.find((n) => n.slug === C.state);
      if (!st || st.species.length < 2) return;
      U_.tabs.replaceChildren(...st.species.map((x) => x.key === SP.key
        ? el('span', { class: 'on', 'aria-current': 'page', text: x.name })
        : el('a', { href: AREAKEY === code ? x.path : x.path + 'unit/#u=' + encodeURIComponent(EP.sel), text: x.name })));   // Wyoming: elk and deer areas differ, so go to the planner
    }).catch(() => {});
    window.addEventListener('hashchange', () => {
      try { const h = new URLSearchParams(location.hash.slice(1)); if (h.get('u') && h.get('u') !== EP.sel) { EP.sel = h.get('u'); redraw(); } } catch (e) { /* ignore */ }
    });
  }
  function drawUnit() {
    const info = unitInfo.get(EP.sel) || {};
    const r = selRow();
    const M = MNAME[EP.method];
    document.title = uname(EP.sel) + ' | ' + C.title + ' | Big Game Planner';
    U_.title.textContent = uname(EP.sel);
    U_.back.textContent = SPNAME;
    U_.crumbUnit.textContent = ' / ' + uname(EP.sel);
    U_.back.href = '../#' + hashFor(EP.sel);
    const facts = [C.name + ' ' + SP.plural,
      info.zone ? (DRAW ? info.zone + ' ' + Z : info.zone) : '',
      info.area ? info.area : '',
      info.publicShare != null ? pct(info.publicShare) + ' public land' + (info.stateShare != null ? ' (' + pct(info.fedShare) + ' federal, ' + pct(info.stateShare) + ' state)' : '') : '',
      info.areaKm2 ? comma(Math.round(info.areaKm2 * 0.386102)) + ' sq mi' : '',
      WATER ? comma(waterOf(EP.sel).springs) + ' mapped springs (' + d3.format('.2f')(waterOf(EP.sel).perSqMi || 0) + ' per sq mi)' + (waterOf(EP.sel).wallows ? ', ' + waterOf(EP.sel).wallows + ' named wallow' + (waterOf(EP.sel).wallows > 1 ? 's' : '') : '') : ''].filter(Boolean);
    U_.sub.textContent = facts.join(' · ') + '.';
    const uHunts = REGS && REGS.units && REGS.units[EP.sel] ? REGS.units[EP.sel].hunts || [] : [];
    const pickLink = uHunts.length ? el('a', { href: '#', class: 'ep-starhint', text: 'Applying in the draw? Add the hunt you want below ↓ (your plan uses hunts)' }) : null;
    if (pickLink) pickLink.addEventListener('click', (e) => { e.preventDefault(); setMode('d', true); U_.rules.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    U_.star.replaceChildren(starBtn(unitItem(EP.sel)), pickLink);
    const feat0 = S.geo.features.find((f) => f.properties.unit === EP.sel);
    const fname = (C.name + ' ' + U + ' ' + EP.sel).replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, ' ');
    const dlBtn = (t, fn) => { const b = el('button', { type: 'button', class: 'ep-colbtn', text: t }); b.addEventListener('click', fn); return b; };
    U_.dl.replaceChildren(...(feat0 ? ['Download this ' + lu + '\'s outline: ',
      dlBtn('KML (onX, Google Earth)', () => saveFile(fname + '.kml', kmlOf(uname(EP.sel), feat0.geometry), 'application/vnd.google-earth.kml+xml')), ' ',
      dlBtn('GPX (GPS units)', () => saveFile(fname + '.gpx', gpxOf(uname(EP.sel), feat0.geometry), 'application/gpx+xml')),
      el('span', { class: 'ep-sub', text: ' Simplified outline: check the agency map for exact boundaries.' })] : []));
    if (AREAKEY !== code && U_.tabs.querySelector('a')) U_.tabs.querySelectorAll('a').forEach((a) => { a.href = a.href.split('#')[0] + '#u=' + encodeURIComponent(EP.sel); });

    // KPI cards
    const card = (lbl, big, sub, hot) => el('div', { class: 'ep-card' }, el('p', { class: 'ep-kl', text: lbl }), el('div', { class: 'ep-big', text: big }), el('div', { class: 'ep-sub', text: sub }));
    const st = statewide(EP.method, EP.win);
    U_.kpis.replaceChildren(
      !r && drawOnly(EP.sel) ? (() => { const x = drawOnlyStats(EP.sel, EP.method); const c = card((REGS.drawWord || 'Draw hunt') + 's only' + (x.used ? ', ' + x.year : ''), x.used ? pct(x.success, '.1%') : '—', drawOnlyLine(EP.sel) + ' See the ' + (REGS.drawWord || 'draw hunt').toLowerCase() + 's below.'); c.classList.add('ep-drawonly'); return c; })()
        : card('Success, ' + M + ', ' + W_SHORT[EP.win], r ? pct(r.success, '.1%') : '—', r ? rankText(rankOf(r, 'success')) + (st != null ? '. Statewide ' + pct(st, '.1%') + '.' : '') : 'No ' + M + ' reports in this window.'),
      oddsCard(info),
      HAS6 ? card((r && trophyWarn(r).length ? '⚑ ' : '') + TROPHY_M + ' per hunter', r ? pct(r.sixSucc, '.1%') : '—', r ? rankText(rankOf(r, 'sixSucc')) + (r.sixN != null ? ' From ' + comma(Math.round(r.sixN)) + ' ' + SP.males + ' measured.' : '') + trophyWarn(r).map((w) => ' ⚑ ' + w).join('') : '—') : card(MALES + ' per hunter', r ? pct(r.bullSucc, '.1%') : '—', r ? rankText(rankOf(r, 'bullSucc')) : '—'),
      card('Hunters per year', r ? comma(r.hunters) : '—', r ? (r.density != null ? d3.format(r.density < 1 ? '.2f' : '.1f')(r.density) + ' per sq mi' + (info.publicShare ? ' (' + d3.format(r.density / info.publicShare < 1 ? '.2f' : '.1f')(r.density / info.publicShare) + ' per sq mi of public land)' : '') + '. ' : '') + (r.elk >= 100 ? comma(Math.round(r.elk)) : fmt('elk', r.elk)) + ' ' + SP.plural + ' taken a year' + (r.daysPer != null ? ', ' + fmt('daysPer', r.daysPer) + ' days per ' + SP.singular : '') : '—'),
      card('Public land', pct(info.publicShare), (info.stateShare != null ? pct(info.fedShare) + ' federal, ' + pct(info.stateShare) + ' state (' + pct(info.trustShare) + ' trust land, ' + pct(info.wildShare) + ' ' + AG.fw + ').' : 'Federal land open to hunting.') + (pubFlag(info.publicShare) ? ' Under your ' + EP.pub + '% flag.' : '')));
    safe(() => unitCardDetails(r, info));
    if (!REGS) loadRegs().then((d) => { if (d && VIEW === 'unit') safe(drawUnit); });
    // flags and Access Yes!
    drawFlags();
    drawAccess(info);

    // zoomed map with neighbors
    drawUnitMap();
    if (MIG) drawMigration();
    if (FIRE) drawFire();
    if (RANGE) safe(drawRange);
    if (SNOW) safe(drawSnow);

    // every weapon, this window
    U_.wcap.textContent = 'Each weapon\'s general season in this ' + lu + ', ' + (EP.win === '1' ? LAST : W_SHORT[EP.win] + ' average') + '. Rank is among ' + Us + ' with 25+ hunters a year for that weapon.';
    const cols = [['Weapon', null], ['Success', 'success', '.1%'], ['Rank', null], [MALES + ' per hunter', 'bullSucc', '.1%'], ...(HAS6 ? [[TROPHY_M + ' per hunter', 'sixSucc', '.1%']] : []),
      [FEMALES + ' in harvest', 'cowShare'], ...(hasDays ? [['Days per ' + SP.singular, 'daysPer']] : []), ['Hunters/yr', 'hunters'], [cap(SP.plural) + '/yr', 'elk']];
    const head = el('tr', {}, ...cols.map((c, i) => el('th', { class: i === 0 ? 'l' : null, text: c[0] })));
    const body = el('tbody', {}, ...C.weapons.map((w) => {
      const x = unitStats.find((q) => q.unit === EP.sel && q.method === w.key && q.win === EP.win);
      const tr = el('tr', { class: w.key === EP.method ? 'sel' : null });
      cols.forEach((c, i) => {
        if (i === 0) return tr.append(el('td', { class: 'l', text: w.label }));
        if (c[0] === 'Rank') { const rk = rankOf(x, 'success'); return tr.append(el('td', { text: rk ? rk.rank + ' of ' + rk.of : '—' })); }
        tr.append(el('td', { text: x ? (c[1] === 'hunters' ? comma(x.hunters) : c[1] === 'elk' ? (x.elk >= 100 ? comma(Math.round(x.elk)) : fmt('elk', x.elk)) : c[1] === 'daysPer' ? fmt(c[1], x[c[1]]) : pct(x[c[1]], c[2])) : '—' }));
      });
      tr.addEventListener('click', () => { EP.method = w.key; document.querySelectorAll('.ep-controls .ep-seg')[0].querySelectorAll('button').forEach((b, i) => { b.classList.toggle('on', C.weapons[i].key === w.key); b.setAttribute('aria-pressed', String(C.weapons[i].key === w.key)); }); redraw(); });
      return tr;
    }));
    U_.wtable.replaceChildren(el('thead', {}, head), body);

    // rules and tags
    const items = [];
    // Idaho nonresident deer draw
    if (info.nrDraw) ['regular', 'whitetail'].forEach((k) => { const x = info.nrDraw[k]; if (x) items.push(['Nonresident ' + (k === 'regular' ? 'regular deer' : 'whitetail') + ' tag, ' + C.nrDrawYear + ' draw', pct(x.odds) + ' of first-choice applicants drew (' + comma(x.drew) + ' of ' + comma(x.apps) + '; ' + comma(x.tags) + ' tags)']); });
    if (hasLegal && info.legal) C.weapons.forEach((w) => items.push([w.label + ': legal ' + SP.plural + ' (' + C.regYear + ')', info.legal[w.key] || '—']));
    if (DRAW) {
      const z = zoneInfo.get(info.zone) || {};
      C.tagOptions.forEach((t) => items.push([t + ' tag', (z.draw && z.draw[t] != null ? 'Nonresident draw odds ' + pct(z.draw[t]) + ' (' + C.drawYear + ')' : 'No ' + t + ' tag in this ' + Z) + (z.draw && z.draw[t] != null ? '. Residents: ' + (cappedFor(z.capped, t) ? 'OTC, capped (can sell out)' : 'OTC') : '')]));
      if (z.nrTags != null) items.push(['Nonresident A tags, ' + C.tagYear, comma(z.nrTags) + ' for the ' + info.zone + ' ' + Z]);
      if (z.units) items.push([cap(Z) + ' ' + Us, z.units.join(', ')]);
    }
    EXTRA.forEach((x) => { if (r && r[x.f] != null) items.push([x.t, pct(r[x.f]) + ' of ' + SP.plural + ' taken, ' + W_SHORT[EP.win]]); });
    U_.items = items;
    drawRules();
  }

  // Unit page: every top card opens to the numbers behind it (year by year, hunt by hunt, land by owner).
  const KOPEN = new Set();
  function kdet(key, label, ...body) {
    const d = el('details', { class: 'ep-kdet', open: KOPEN.has(key) || null }, el('summary', { text: label }), el('div', { class: 'ep-kbody' }, ...body));
    d.addEventListener('toggle', () => { if (d.open) KOPEN.add(key); else KOPEN.delete(key); });
    return d;
  }
  const ktable = (head, rows, foot) => el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-ktable' },
    el('thead', {}, el('tr', {}, ...head.map((h, i) => el('th', { class: i ? null : 'l', text: h })))),
    el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c, i) => el('td', { class: i ? null : 'l', text: c == null ? '—' : String(c) })))),
      foot ? el('tr', { class: 'ep-ktot' }, ...foot.map((c, i) => el('td', { class: i ? null : 'l', text: c == null ? '—' : String(c) }))) : null)));
  function unitCardDetails(r, info) {
    const cards = [...U_.kpis.children];
    const yrs = W_YEARS[EP.win].slice().sort((a, b) => b - a);
    const rows = harvest.filter((x) => x.unit === EP.sel && x.method === EP.method && yrs.includes(x.year)).sort((a, b) => b.year - a.year);
    const sw = (y) => { const v = stateYear.get(EP.method + '|' + y); return v && v.hunters ? v.harvest / v.hunters : null; };
    const none = el('p', { class: 'ep-sub', text: 'No ' + MNAME[EP.method] + ' reports for this ' + lu + ' in ' + W_SHORT[EP.win] + '.' });
    const tot = (k) => d3.sum(rows, (x) => x[k] || 0);
    // 1. success
    if (cards[0] && !cards[0].classList.contains('ep-drawonly')) cards[0].append(kdet('succ', 'Year by year', rows.length ? ktable(['Year', 'Hunters', cap(SP.plural) + ' taken', 'Success', 'Statewide'],
      rows.map((x) => [x.year, comma(x.hunters), comma(x.harvest), pct(x.hunters ? x.harvest / x.hunters : null, '.1%'), pct(sw(x.year), '.1%')]),
      rows.length > 1 ? ['All ' + rows.length, comma(tot('hunters')), comma(tot('harvest')), pct(tot('hunters') ? tot('harvest') / tot('hunters') : null, '.1%'), pct(statewide(EP.method, EP.win), '.1%')] : null) : none,
      el('p', { class: 'ep-sub', text: 'From ' + C.name + '\'s general-season ' + MNAME[EP.method] + ' harvest reports. Units with fewer than 25 hunters a year aren\'t ranked, since a few hunters swing the numbers.' })));
    else if (cards[0] && REGS && REGS.units[EP.sel]) {
      const hs = REGS.units[EP.sel].hunts.map(H_).filter((h) => h && h.last && h.last.hunters);
      cards[0].append(kdet('donly', 'Hunt by hunt', hs.length ? ktable(['Hunt', 'Weapon', 'Hunters', 'Taken', 'Success'],
        hs.map((h) => [h.num + ' ' + (h.name || ''), WLABEL[h.w] || h.method || '', comma(h.last.hunters), comma(h.last.harvest), pct(h.last.success)])) : none));
    }
    // 2. draw odds: every draw hunt covering the unit
    if (cards[1] && REGS && REGS.units[EP.sel]) {
      const dr = (h) => h.draw && h.draw.odds != null ? { odds: h.draw.odds, apps: h.draw.apps, drew: h.draw.drew, span: h.draw.span || h.draw.year }
        : h.last && h.last.odds != null ? { odds: h.last.odds, apps: h.last.apps, drew: h.last.permits, span: h.last.oddsSpan || h.last.year } : null;
      const hs = REGS.units[EP.sel].hunts.map(H_).filter((h) => h && dr(h)).sort((a, b) => dr(b).odds - dr(a).odds);
      if (hs.length) cards[1].append(kdet('odds', 'Every ' + ((w) => w[0].toLowerCase() + w.slice(1))(REGS.drawWord || 'Draw hunt') + ' here', ktable(['Hunt', 'Odds', 'Applied', 'Success'],
        hs.map((h) => [h.num + ' ' + (h.name || '') + ' · ' + (WLABEL[h.w] || h.method || 'any weapon').toLowerCase(), oneIn(dr(h).odds), comma(dr(h).apps), h.last && h.last.success != null ? pct(h.last.success) : '—'])),
        el('p', { class: 'ep-sub', text: 'Pooled over ' + (EP.win === '1' ? 'each hunt\'s latest season' : 'each hunt\'s last ' + EP.win + ' seasons on record') + '. Applied is the total applications for those seasons. Tap See the ' + ((w) => w[0].toLowerCase() + w.slice(1))(REGS.drawWord || 'Draw hunt') + 's for dates, rules and odds by points.' })));
    }
    // 3. trophy
    const six = rows.filter((x) => x.sixPct != null && x.antlered);
    if (cards[2]) cards[2].append(kdet('six', 'Year by year', six.length ? ktable(['Year', cap(SP.males), TROPHY_M, 'Share', 'Per hunter'],
      six.map((x) => { const n = Math.round(x.antlered * x.sixPct / 100); return [x.year, comma(x.antlered), comma(n), pct(x.sixPct / 100), pct(x.hunters ? n / x.hunters : null, '.1%')]; }),
      six.length > 1 ? (() => { const n = d3.sum(six, (x) => x.antlered * x.sixPct / 100), m = d3.sum(six, (x) => x.antlered); return ['All ' + six.length, comma(m), comma(Math.round(n)), pct(m ? n / m : null), pct(r ? r.sixSucc : null, '.1%')]; })() : null)
      : el('p', { class: 'ep-sub', text: 'No antler-point counts for this ' + lu + ' and weapon in ' + W_SHORT[EP.win] + '.' }),
      el('p', { class: 'ep-sub', text: 'Every ' + SP.male + ' counted is shown; with only a few, one animal swings the share a lot, so check the counts.' + (TROPHY10.has(EP.sel) ? ' Over ' + T10_YEARS + ', all weapons: ' + pct(TROPHY10.get(EP.sel).share) + ' of ' + SP.males + ', #' + TROPHY10.get(EP.sel).rank + ' of ' + TROPHY10.get(EP.sel).of + ' ' + Us + '.' : '') })));
    // 4. hunters
    const DAYS = rows.some((x) => x.days != null);
    if (cards[3]) cards[3].append(kdet('hunt', 'Year by year', rows.length ? ktable(['Year', 'Hunters', ...(DAYS ? ['Days'] : []), cap(SP.plural) + ' taken', ...(DAYS ? ['Days per ' + SP.singular] : [])],
      rows.map((x) => [x.year, comma(x.hunters), ...(DAYS ? [x.days != null ? comma(x.days) : '—'] : []), comma(x.harvest), ...(DAYS ? [x.days != null && x.harvest ? d3.format('.1f')(x.days / x.harvest) : '—'] : [])])) : none,
      info.areaKm2 ? el('p', { class: 'ep-sub', text: 'The ' + lu + ' covers ' + comma(Math.round(info.areaKm2 * 0.386102)) + ' sq mi' + (info.publicShare ? ', ' + comma(Math.round(info.areaKm2 * 0.386102 * info.publicShare)) + ' of them public' : '') + '.' }) : null));
    // 5. public land
    if (cards[4] && info.areaKm2) {
      const sq = (v) => v == null ? '—' : comma(Math.round(info.areaKm2 * 0.386102 * v)) + ' sq mi';
      const ac = (v) => v == null ? '—' : comma(Math.round(info.areaKm2 * 247.105 * v));
      const L = [['Federal', info.fedShare ?? info.publicShare]];
      if (info.stateShare != null) L.push(['State trust', info.trustShare], [AG.fw, info.wildShare]);
      L.push(['All public', info.publicShare], ['Private, other', info.publicShare != null ? Math.max(0, 1 - info.publicShare) : null]);
      cards[4].append(kdet('land', 'Who owns it', ktable(['Owner', 'Share', 'Sq mi', 'Acres'], L.map(([t, v]) => [t, pct(v), sq(v).replace(' sq mi', ''), ac(v)])),
        el('p', { class: 'ep-sub', text: 'Federal is Forest Service, BLM, Bureau of Reclamation and Fish and Wildlife Service land.' + (info.stateShare != null ? ' State trust is ' + AG.trust + '.' : '') + ' All public counts overlaps once. Measured from the ' + lu + ' outline. Some public parcels have no legal access: turn on Public land by agency on the map below to see them.' })));
    }
  }

  // Unit page: a draw-odds card next to success and hunters. General-tag draws (Idaho nonresidents) and the
  // draw hunts covering the unit for the weapon picked; tap through to the full list below.
  function oddsCard(info) {
    const lines = [];
    let big = null, lbl = 'Draw odds';
    const z = zoneInfo.get(info.zone || zoneOfUnit.get(EP.sel) || '');
    if (DRAW && z && z.draw) {
      const tags = C.tagOptions.filter((t) => z.draw[t] != null);
      if (tags.length && C.residency && EP.res === 'r') {
        lines.push('Residents buy ' + tags.join(' and ') + ' tags for the ' + z.zone + ' zone over the counter: no draw. Switch to Nonresident above for the draw odds.');
        big = null; lbl = 'Resident tags, ' + z.zone + ' zone';
      } else if (tags.length) {
        const t = tags.includes(EP.tag) ? EP.tag : tags[0], others = tags.filter((x) => x !== t);
        lines.push('Of nonresidents who picked the ' + z.zone + ' zone ' + t + ' tag first in IDFG\'s ' + C.drawYear + ' draw, ' + pct(+z.draw[t]) + ' drew one.'
          + (others.length ? ' ' + others.map((x) => x + ' tag: ' + pct(+z.draw[x])).join(', ') + '.' : '')
          + (z.nrTags ? ' ' + comma(z.nrTags) + ' nonresident ' + tags[0] + ' tags in the zone.' : '') + ' The tags cover different seasons: check which one has your weapon\'s season below.');
        big = +z.draw[t]; lbl = 'Nonresident draw odds, ' + z.zone + ' zone ' + t + ' tag (' + C.drawYear + ')';
      }
    }
    if (info.nrDraw) {
      const g = [info.nrDraw.regular && pct(info.nrDraw.regular.odds) + ' drew a regular deer tag', info.nrDraw.whitetail && pct(info.nrDraw.whitetail.odds) + ' a whitetail-only tag'].filter(Boolean);
      if (g.length) { lines.push('Of nonresidents who picked ' + lu + ' ' + EP.sel + ' first in IDFG\'s ' + C.nrDrawYear + ' draw, ' + g.join(' and ') + '. Residents buy deer tags over the counter.'); if (big == null) { big = (info.nrDraw.regular || info.nrDraw.whitetail).odds; lbl = 'Nonresident draw odds, ' + (info.nrDraw.regular ? 'regular' : 'whitetail') + ' deer tag (' + C.nrDrawYear + ')'; } }
    }
    let go = null;
    if (REGS && REGS.units[EP.sel]) {
      // Washington keeps last year's permits ÷ applications on h.last; the other states keep the draw on h.draw
      const dr = (h) => h.draw && h.draw.odds != null ? h.draw : h.last && h.last.odds != null ? { odds: h.last.odds, year: h.last.year, span: h.last.oddsSpan } : null;
      const all = REGS.units[EP.sel].hunts.map(H_).filter((h) => h && dr(h));
      const byW = C.weapons.some((w) => all.some((h) => h.w === w.key)) ? all.filter((h) => h.w === EP.method) : all;
      const nr = EP.method === 'nr';
      const odds = (h) => { const a = MY.pts != null && h.points ? oddsAt(h, MY.res, MY.pts) : null; return a ? a.odds : nr && dr(h).nrApps ? dr(h).nrDrew / dr(h).nrApps : dr(h).odds; };
      const hs = byW.filter((h) => odds(h) != null).sort((a, b) => odds(b) - odds(a));
      const dw = REGS.drawWord || 'Draw hunt', D1 = dw[0].toLowerCase() + dw.slice(1), D = D1 + 's', Dn = (n) => n + ' ' + (n === 1 ? D1 : D);
      if (hs.length) {
        const best = hs[0], yr = dr(best).span || d3.max(hs, (h) => dr(h).year);
        lines.push(Dn(hs.length) + (byW !== all ? ' for ' + MNAME[EP.method] : '') + (hs.length === 1 ? ' covers' : ' cover') + ' this ' + lu + ' (' + yr + (REGS.agency === 'WDFW' ? ' permits ÷ applications' : ' draw') + (MY.pts != null ? ', at your ' + MY.pts + ' points' : nr ? ', nonresidents' : '') + '). Easiest: ' + best.num + ' ' + (best.name || '') + ', ' + oneIn(odds(best)) + '.'
          + (hs.length > 1 ? ' Hardest: ' + hs[hs.length - 1].num + ', ' + oneIn(odds(hs[hs.length - 1])) + '.' : ''));
        if (big == null) { big = odds(best); lbl = 'Best draw odds, ' + yr + (EP.win !== '1' && dr(best).seasons > 1 ? ' pooled' : ''); }
      } else if (all.length) lines.push(Dn(all.length) + (all.length === 1 ? ' covers' : ' cover') + ' this ' + lu + ', none for ' + MNAME[EP.method] + '.');
      if (all.length) {
        go = el('a', { href: '#', class: 'ep-kgo', text: 'See the ' + D + ' ↓' });
        go.addEventListener('click', (e) => { e.preventDefault(); setMode('d', true); U_.rules.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
      }
    } else if (!REGS) lines.push('Loading draw hunts…');
    if (!lines.length) lines.push('No draw for this ' + lu + ': general tags here are OTC.');
    return el('div', { class: 'ep-card' }, el('p', { class: 'ep-kl', text: lbl }), el('div', { class: 'ep-big', text: big == null ? (lines[0].startsWith('No draw') || /over the counter/.test(lines[0]) ? 'OTC' : '—') : oneIn(big) }),
      el('div', { class: 'ep-sub', text: lines.join(' ') }), go);
  }

  // ---------- seasons and rules (pipeline/regs.py): general seasons, draw hunts, agency links ----------
  const regsUrl = dataUrl.replace('.json', '-regs.json');
  let rulesAllW = false;
  const RSORT = { f: null, dir: 'desc' };   // unit page draw tables: tap a heading to sort
  let REGS = null, regsP = null, ruleTab = EP.mode === 'd' ? 'd' : null;
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return { y, m, d, t: MON[m - 1] + ' ' + d }; };
  const range = (a, b) => {
    if (!a) return '—';
    const x = day(a), y = b ? day(b) : null;
    if (!y || a === b) return x.t;
    return (x.m === y.m && x.y === y.y ? x.t + '–' + y.d : x.t + ' – ' + y.t) + (y.y !== x.y ? ', ' + y.y : '');
  };
  const ranges = (ds) => ds.map((d) => range(d[0], d[1])).join('; ');
  const WLABEL = Object.assign({ archery: 'Archery', muzzleloader: 'Muzzleloader', modern: 'Modern firearm', rifle: 'Any weapon', '': 'Other weapons' },
    Object.fromEntries(C.weapons.map((w) => [w.key, w.label])));
  const whoText = (w) => !w || /open to all/i.test(w) ? 'All hunters' : w;
  const oneIn = (p) => p == null ? '—' : p <= 0 ? 'None drawn' : p >= 0.995 ? 'Everyone drew' : p >= 0.1 ? pct(p) : '1 in ' + comma(Math.round(1 / p));
  // Odds at a given number of bonus/preference points, where the agency publishes them (Montana).
  // Points are kept per planner (each state and species has its own points), in bgp-points.by[code].
  const MY = { res: 'res', pts: null };
  const loadMy = () => {
    try {
      const v = JSON.parse(localStorage.getItem('bgp-points') || 'null');
      if (v && (v.res === 'res' || v.res === 'nr')) MY.res = v.res;
      MY.pts = v && v.by && v.by[code] != null ? v.by[code] : v && !v.by && v.pts != null ? v.pts : null;   // older saves had one number
    } catch (e) { /* storage may be off */ }
  };
  loadMy();
  const saveMy = () => {
    try {
      const v = JSON.parse(localStorage.getItem('bgp-points') || 'null') || {};
      v.res = MY.res; v.by = v.by || {};
      if (MY.pts == null) delete v.by[code]; else v.by[code] = MY.pts;
      delete v.pts;
      localStorage.setItem('bgp-points', JSON.stringify(v));
    } catch (e) { /* storage may be off */ }
  };
  // Signed in on another device: account.js merges the saved points and shortlist, then this redraws.
  window.addEventListener('bgp-synced', () => { loadMy(); try { document.querySelectorAll('.ep-slcount').forEach((e) => { e.textContent = String(slGet().length); }); redraw(); } catch (e) { /* page not ready */ } });
  const oddsAt = (h, res, pts) => {
    const rows = h.points && h.points[res];
    if (!rows || !rows.length || pts == null) return null;
    let r = rows.filter((x) => x[0] <= pts).pop();
    const exact = r && r[0] === pts;
    if (!r) r = rows[0];
    return r[1] ? { odds: r[2] / r[1], at: r[0], apps: r[1], drew: r[2], exact } : null;
  };
  // Point creep: the points needed to draw each year (preference-point draws), its trend, and a projection.
  const creepOf = (h, who) => {
    const c = h.cut && h.cut[who];
    if (!c) return null;
    const s = Object.entries(c).filter(([, v]) => v != null).map(([y, v]) => [+y, +v]).sort((a, b) => a[0] - b[0]);
    if (!s.length) return null;
    const [ly, lv] = s[s.length - 1];
    let slope = 0;
    if (s.length >= 3) {   // least-squares trend over the years on record
      const mx = d3.mean(s, (d) => d[0]), my = d3.mean(s, (d) => d[1]), den = d3.sum(s, (d) => (d[0] - mx) ** 2);
      slope = den ? d3.sum(s, (d) => (d[0] - mx) * (d[1] - my)) / den : 0;
    }
    return { s, year: ly, now: lv, slope, n: s.length, need: (y) => Math.max(0, lv + slope * (y - ly)) };
  };
  // First draw year you'd likely draw in, holding `pts` points going into the draw of year `from` and earning one a year.
  const likelyYear = (cr, pts, from) => {
    if (!cr || pts == null) return null;
    for (let k = 0; k < 30; k++) if (pts + k >= cr.need(from + k) - 1e-9) return from + k;
    return Infinity;
  };
  // Average points held by the applicants who drew, from the latest draw's results by point level
  const avgDrawn = (h, who) => {
    const rows = h.points && h.points[who];
    if (!rows || !rows.length) return null;
    const d = d3.sum(rows, (r) => r[2]);
    return d ? { avg: d3.sum(rows, (r) => r[0] * r[2]) / d, n: d, max: d3.max(rows.filter((r) => r[2]), (r) => r[0]), min: d3.min(rows.filter((r) => r[2]), (r) => r[0]) } : null;
  };
  const trendTxt = (cr) => cr.n < 3 ? '' : cr.slope >= 0.15 ? ' · +' + d3.format('.1~f')(cr.slope) + '/yr' : cr.slope <= -0.15 ? ' · ' + d3.format('.1~f')(cr.slope) + '/yr' : ' · steady';
  const cutTip = (cr) => 'Points needed to draw by points, by year: ' + cr.s.map(([y, v]) => y + ': ' + v).join(', ') + '.'
    + (cr.n >= 3 ? ' Next year about ' + d3.format('.1~f')(cr.need(cr.year + 1)) + ' if the trend holds.' : ' Too few years for a trend.');
  const pointsLine = (h, res) => (h.points && h.points[res] || []).filter((x) => x[1] >= 3).slice(0, 12).map((x) => x[0] + ' pts ' + (x[1] ? (x[2] / x[1] >= 0.995 ? '100%' : x[2] / x[1] > 0 && x[2] / x[1] < 0.01 ? '<1%' : pct(x[2] / x[1])) : '—')).join(' · ');
  const loadRegs = () => regsP || (regsP = fetch(regsUrl).then((x) => x.ok ? x.json() : null).catch(() => null).then((d) => { REGS = d; return d; }));
  // Units with no general season, only draw hunts (e.g. Idaho's Owyhee and Hells Canyon elk units). Harvest reports
  // only cover general seasons, so these come up empty; the draw hunts' own last-season results stand in.
  const drawOnly = (u) => { const ru = REGS && !REGS.noGeneral && REGS.units[u]; return !!(ru && !ru.general.length && ru.hunts.length); };
  function drawOnlyStats(u, w) {
    const hs = REGS.units[u].hunts.map(H_).filter(Boolean);
    const pick = (list) => list.filter((h) => h.last && h.last.hunters > 0);
    let use = pick(hs.filter((h) => h.w === w)), mine = true;
    if (!use.length) { use = pick(hs); mine = false; }
    const hunters = d3.sum(use, (h) => h.last.hunters), harvest = d3.sum(use, (h) => h.last.harvest || 0);
    return { n: hs.length, used: use.length, mine, hunters, harvest, success: hunters ? harvest / hunters : null,
      year: d3.max(use, (h) => h.last.year), wide: use.some((h) => (h.units || []).length > 1) };
  }
  const drawOnlyLine = (u) => {
    const x = drawOnlyStats(u, EP.method), D = (REGS.drawWord || 'Draw hunt').toLowerCase() + 's';
    if (!x.used) return 'No general season: ' + x.n + ' ' + D + ' only.';
    return 'No general season: ' + x.n + ' ' + D + ' only. In ' + x.year + ', ' + comma(x.hunters) + ' hunters in ' + (x.mine ? MNAME[EP.method] + ' ' : '') + D +
      ' here took ' + comma(x.harvest) + ' ' + (x.harvest === 1 ? SP.singular : SP.plural) + ' (' + pct(x.success) + ' success)' + (x.wide ? ', counting hunts whose areas reach into neighboring ' + Us : '') + '.';
  };
  function weaponGroups(list, wOf) {
    const order = [EP.method, ...C.weapons.map((w) => w.key), 'archery', 'muzzleloader', 'modern', 'rifle', ''];
    const g = d3.group(list, wOf);
    return [...g.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((k) => [k, g.get(k)]);
  }
  function drawRules() {
    if (!U_.rules) return;
    const box = U_.rules;
    if (!REGS) {
      box.replaceChildren(el('h2', { text: 'Seasons and rules' }), el('p', { class: 'ep-cap', text: 'Loading seasons…' }));
      loadRegs().then((d) => {
        if (d) return drawOnly(EP.sel) ? safe(drawUnit) : drawRules();
        const inf = unitInfo.get(EP.sel) || {};
        box.replaceChildren(el('h2', { text: 'Tags and rules' }), U_.items && U_.items.length ? el('dl', { class: 'ep-dl' }, ...U_.items.flatMap(([a, b]) => [el('dt', { text: a }), el('dd', { text: b })])) : null,
          inf.regsUrl || inf.mapUrl ? el('p', {}, 'Seasons, legal ' + SP.plural + ' and permits for this ' + lu + ': ', inf.regsUrl ? el('a', { href: inf.regsUrl, target: '_blank', rel: 'noopener', text: 'agency hunting guide for ' + U + ' ' + EP.sel }) : null,
            inf.regsUrl && inf.mapUrl ? ' · ' : null, inf.mapUrl ? el('a', { href: inf.mapUrl, target: '_blank', rel: 'noopener', text: U + ' map (PDF)' }) : null) : null,
          el('p', { class: 'ep-cap', text: C.foot }));
      });
      return;
    }
    const R = REGS, ru = R.units[EP.sel] || { general: [], hunts: [] };
    // follows the General/Draw switch at the top (units with only draw hunts always show draws)
    ruleTab = R.noGeneral || drawOnly(EP.sel) || EP.mode === 'd' ? 'd' : 'g';
    // follow the weapon picked above: that weapon's seasons, plus any-weapon ones (which it can hunt too)
    const WSET = ['archery', 'muzzleloader', 'modern', 'rifle'];
    const wPick = WSET.includes(EP.method) && !rulesAllW ? EP.method : null;
    const wOk = (w) => !wPick || w === wPick || w === '' || w === 'rifle';
    const huntsAll = ru.hunts.map(H_).filter(Boolean), hunts = huntsAll.filter((h) => wOk(h.w));
    const genAll = ru.general, gen = genAll.filter((x) => wOk(x.w));
    const drawName = R.drawWord + 's';
    const tabs = el('span', { class: 'ep-seg', role: 'group', 'aria-label': 'Season type' });
    [['g', 'General seasons' + (R.agency === 'WDFW' ? ' (OTC)' : '') + (R.noGeneral ? '' : ' · ' + gen.length)], ['d', drawName + ' (draw) · ' + hunts.length]].forEach(([v, t]) => {
      const b = el('button', { type: 'button', class: ruleTab === v ? 'on' : null, 'aria-pressed': String(ruleTab === v), text: t });
      b.addEventListener('click', () => {
        if (v === ruleTab) return;
        const y0 = U_.rules.getBoundingClientRect().top;   // keep this card where it is on screen
        setMode(v, true);
        window.scrollBy(0, U_.rules.getBoundingClientRect().top - y0);
      });
      tabs.append(b);
    });
    const body = el('div', { class: 'ep-rules' });
    const hidden = (ruleTab === 'g' ? genAll.length - gen.length : huntsAll.length - hunts.length);
    if (WSET.includes(EP.method) && (hidden || rulesAllW)) {
      const t = el('button', { type: 'button', class: 'ep-linkbtn', text: rulesAllW ? 'Show only ' + MNAME[EP.method].toLowerCase() : 'Show all weapons (' + hidden + ' more)' });
      t.addEventListener('click', () => { rulesAllW = !rulesAllW; drawRules(); });
      body.append(el('p', { class: 'ep-cap' }, rulesAllW ? 'Showing every weapon. ' : 'Showing ' + MNAME[EP.method].toLowerCase() + ' seasons, plus any that allow every weapon, to match the weapon picked above. ', t));
    }
    const noteList = (arr) => arr && arr.length ? el('ul', { class: 'ep-rnotes' }, ...arr.map((t) => el('li', { text: t }))) : null;
    if (ruleTab === 'g') {
      // Idaho zone tag facts stay at the top (draw odds for nonresidents, caps).
      const keep = (U_.items || []).filter(([a]) => !/legal/i.test(a));
      if (keep.length) body.append(el('dl', { class: 'ep-dl' }, ...keep.flatMap(([a, b]) => [el('dt', { text: a }), el('dd', { text: b })])));
      if (R.noGeneral) body.append(el('p', {}, 'General season dates and legal ' + SP.plural + ' for this ' + lu + ' aren\'t loaded here yet: see ', ru.url ? el('a', { href: ru.url, target: '_blank', rel: 'noopener', text: R.agency + '\'s hunting guide for ' + U + ' ' + EP.sel }) : R.agency + '\'s regulations', '.'));
      else if (!gen.length) body.append(el('p', { text: 'No general ' + SP.singular + ' season in this ' + lu + ' in ' + R.year + '. Check the draw hunts.' }));
      weaponGroups(gen, (s) => s.w).forEach(([w, ss]) => {
        body.append(el('h3', { text: WLABEL[w] || cap(ss[0].method || 'Other') }));
        const tb = el('tbody', {}, ...ss.map((s) => el('tr', {},
          el('td', { class: 'l nowrap', text: range(s.open, s.close) }),
          el('td', { class: 'l', text: s.legal || '—' }),
          el('td', { class: 'l', text: whoText(s.who) }),
          el('td', { class: 'l ep-rwhere' }, s.where ? el('b', { text: s.where + '. ' }) : null, s.tag ? s.tag + '. ' : null, noteList(s.notes),
            s.url ? el('a', { href: s.url, target: '_blank', rel: 'noopener', text: 'IDFG hunt page' }) : null))));
        body.append(el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' }, el('thead', {}, el('tr', {}, ...['Dates', 'Legal ' + SP.plural, 'Who can hunt', 'Where and notes'].map((t) => el('th', { class: 'l', text: t })))), tb)));
      });
    } else {
      if (!hunts.length) body.append(el('p', { text: 'No ' + drawName.toLowerCase() + ' for ' + SP.plural + ' cover this ' + lu + ' in ' + R.year + '.' }));
      else body.append(el('p', { class: 'ep-cap', text: (EP.win === '1' ? 'Latest season shown; pick 5, 10 or 20 years above to pool more. ' : 'Odds and success are pooled over each hunt\'s last ' + EP.win + ' seasons on record (pick the window above); the newest draw\'s point classes are shown where the agency publishes them. ') + (R.agency === 'WDFW'
        ? 'Draw odds are the ' + WSPAN() + ' permits ÷ applications for the same hunt. Washington\'s draw is weighted by your points, so your own odds can be well above or below that. Success is the share of permit holders who reported a kill.'
        : R.agency === 'FWP' ? 'Draw odds are applicants who drew in FWP\'s ' + R.year + ' drawing, overall and for nonresidents. Under each hunt: the share who drew at each bonus-point level (residents), from FWP\'s detailed bonus-point statistics.'
        : R.agency === 'WGFD' ? 'Draw odds are first-choice applicants who drew in WGFD\'s ' + R.year + ' draw: residents draw at random, nonresidents get 75% of licenses by preference points and 25% at random. Odds by points are estimates that add the random share. Special (higher fee) nonresident licenses are drawn separately and noted under the hunt. Success is from the ' + (R.harvestYear || R.year) + ' harvest survey, by license type.'
        : R.agency === 'ODFW' ? 'Draw odds are first-choice applicants who drew in ODFW\'s ' + R.year + ' draw, overall and for residents and nonresidents. Odds by preference points are estimates: ODFW gives 75% of tags by points and the rest by random draw. Success is from the ' + (R.harvestYear || R.year) + ' season\'s mandatory harvest reports.'
        : 'Draw odds are first-choice applicants who drew in the ' + R.year + ' draw, overall and for residents and nonresidents. Success is from the ' + (R.year - 1) + ' season.') }));
      const UPTS = hunts.some((h) => h.last && h.last.p4 != null);
      const HDATES = hunts.some((h) => h.dates && h.dates.length), HSUCC = hunts.some((h) => h.last);
      if (UPTS) body.append(el('p', { class: 'ep-cap', text: '4+ pt and 5+ pt are shares of the bucks taken over the ' + WSPAN() + ' harvest reports, in WDFW\'s harvest-report point classes (4+ counts the 4 and 5+ classes).' }));
      const rv = (h, f) => {
        const d = h.draw, l = h.last;
        return f === 'num' ? String(h.num) : f === 'name' ? h.name || '' : f === 'legal' ? h.legal || '' : f === 'start' ? (h.dates && h.dates[0] && h.dates[0][0]) || null
          : f === 'permits' ? h.permits : f === 'odds' ? (d ? d.odds : l ? l.odds : null) : f === 'success' ? (l ? l.success : null)
          : f === 'p4' ? (l ? l.p4 : null) : f === 'p5' ? (l ? l.p5 : null) : null;
      };
      const rsort = (hs) => {
        if (!RSORT.f) return hs;
        const k = RSORT.dir === 'asc' ? 1 : -1;
        return hs.slice().sort((a, b) => {
          const x = rv(a, RSORT.f), y = rv(b, RSORT.f);
          if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;   // blanks last
          return (typeof x === 'string' ? x.localeCompare(y, undefined, { numeric: true }) : x - y) * k;
        });
      };
      weaponGroups(hunts, (h) => h.w).map(([w, hs]) => [w, rsort(hs)]).forEach(([w, hs]) => {
        body.append(el('h3', { text: WLABEL[w] || cap(hs[0].method || 'Other') }));
        const tb = el('tbody');
        hs.forEach((h) => {
          const d = h.draw, l = h.last;
          const odds = d ? oneIn(d.odds) : l && l.odds != null ? oneIn(l.odds) : '—';
          const oddsSub = d ? comma(d.apps) + ' applied, ' + comma(d.drew) + ' drew' + (d.nrApps ? ' · NR ' + oneIn(d.nrDrew / d.nrApps) : '') : l && l.apps ? comma(l.apps) + ' applied for ' + comma(l.permits) + ' (' + l.year + ')' : '';
          const tr = el('tr', {},
            el('td', { class: 'l nowrap' }, starBtn(huntItem(h), true), el('a', { href: huntHref(h), title: 'Everything on hunt ' + h.num, text: h.num })),
            el('td', { class: 'l' }, el('b', { text: h.name }), h.category ? el('div', { class: 'ep-sub', text: h.category }) : null),
            HDATES ? el('td', { class: 'l nowrap', text: ranges(h.dates) }) : null,
            el('td', { class: 'l', text: (h.legal || '—') + (h.who && !/open to all/i.test(h.who) ? ' · ' + h.who : '') }),
            el('td', { text: h.permits != null ? comma(h.permits) : '—' }),
            el('td', {}, el('b', { text: odds }), oddsSub ? el('div', { class: 'ep-sub', text: oddsSub }) : null),
            HSUCC ? el('td', { text: l && l.success != null ? pct(l.success) : '—' }) : null,
            ...(UPTS ? [el('td', {}, l && l.p4 != null ? ptCell(l.p4, l.p4n, l.bucks) : '—'), el('td', {}, l && l.p5 != null ? ptCell(l.p5, l.p5n, l.bucks) : '—')] : []));
          tb.append(tr);
          const extra = [h.units && h.units.length > 1 ? cap(Us) + ': ' + h.units.join(', ') : '', h.where || '',
            h.points && h.points.res ? 'Residents by bonus points: ' + pointsLine(h, 'res') : '', h.points && h.points.nr && pointsLine(h, 'nr') ? 'Nonresidents: ' + pointsLine(h, 'nr') : ''].filter(Boolean);
          if (extra.length || (h.notes && h.notes.length)) tb.append(el('tr', { class: 'ep-rsub' }, el('td', {}), el('td', { class: 'l', colspan: (UPTS ? 8 : 6) - (HDATES ? 0 : 1) - (HSUCC ? 0 : 1) }, extra.length ? el('div', { text: extra.join('. ') }) : null, noteList(h.notes))));
        });
        body.append(el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' }, el('thead', {}, el('tr', {}, ...[['num', 'Hunt'], ['name', 'Name'], HDATES ? ['start', 'Dates'] : null, ['legal', 'Legal ' + SP.plural], ['permits', 'Permits ' + R.year], ['odds', 'Draw odds'], HSUCC ? ['success', 'Success'] : null, ...(UPTS ? [['p4', '4+ pt bucks'], ['p5', '5+ pt bucks']] : [])].filter(Boolean).map(([f, t], i) => {
          const on = RSORT.f === f;
          const th = el('th', { class: [i < (HDATES ? 4 : 3) ? 'l' : '', on ? 'ep-' + RSORT.dir : ''].join(' ').trim() || null, tabindex: 0, 'aria-sort': on ? (RSORT.dir === 'asc' ? 'ascending' : 'descending') : 'none', title: 'Sort by ' + t.toLowerCase(), text: t });
          const go = () => { RSORT.dir = on ? (RSORT.dir === 'asc' ? 'desc' : 'asc') : (i < (HDATES ? 4 : 3) ? 'asc' : 'desc'); RSORT.f = f; drawRules(); };
          th.addEventListener('click', go); th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
          return th;
        }))), tb)));
      });
    }
    const links = [ru.url ? { t: R.agency + ' page for ' + U + ' ' + EP.sel, url: ru.url } : null, ...(R.links || [])].filter(Boolean);
    box.replaceChildren(el('h2', { text: 'Seasons and rules, ' + R.year }), el('div', { class: 'ep-controls ep-rtabs' }, tabs), body,
      el('p', { class: 'ep-cap' }, 'Official rules: ', ...links.flatMap((x, i) => [i ? ' · ' : null, el('a', { href: x.url, target: '_blank', rel: 'noopener', text: x.t })]).filter(Boolean)),
      el('p', { class: 'ep-cap', text: 'From ' + R.agency + '\'s own regulation data, built ' + R.built + '. Seasons, closures and permit numbers change; ' + C.foot.charAt(0).toLowerCase() + C.foot.slice(1) }));
  }
  // Interactive satellite map of the unit (Leaflet). Falls back to the drawn map if Leaflet didn't load.
  let LM = null;
  function drawUnitMap() {
    const LF = window.L;
    if (!LF || !LF.map) return drawUnitMapSvg();
    const box = U_.map;
    const feat = S.geo.features.find((f) => f.properties.unit === EP.sel);
    U_.mapTitle.textContent = uname(EP.sel) + ' on the map';
    if (!feat) { box.textContent = 'No map outline for this ' + lu + '.'; LM = null; return; }
    const rows = new Map(unitStats.filter((r) => r.method === EP.method && r.win === EP.win).map((r) => [r.unit, r]));
    if (!LM) {
      box.replaceChildren();
      const mapEl = el('div', { class: 'ep-leaflet' });
      const big = el('button', { type: 'button', class: 'ep-colbtn ep-bigbtn', text: 'Larger map' });
      big.addEventListener('click', () => { const on = box.classList.toggle('big'); big.textContent = on ? 'Smaller map' : 'Larger map'; setTimeout(() => { LM.map.invalidateSize(); LM.map.fitBounds(LM.unitLayer.getBounds(), { padding: [30, 30] }); }, 60); });
      box.append(mapEl, big);
      const usgs = (svc) => 'https://basemap.nationalmap.gov/arcgis/rest/services/' + svc + '/MapServer/tile/{z}/{y}/{x}';
      const attr = 'Imagery: USGS The National Map (USDA NAIP)';
      const base = {
        'Satellite': LF.tileLayer(usgs('USGSImageryOnly'), { maxNativeZoom: 16, maxZoom: 18, attribution: attr }),
        // USGS retired its imagery-with-labels service (USGSImageryTopo), so roads and place names come from
        // Esri's reference overlays on top of the same USGS imagery.
        'Satellite with roads and names': LF.layerGroup([
          LF.tileLayer(usgs('USGSImageryOnly'), { maxNativeZoom: 16, maxZoom: 18, attribution: attr }),
          LF.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 19, maxZoom: 18, attribution: 'Roads and names: Esri, HERE, Garmin, USGS' }),
          LF.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 19, maxZoom: 18 })]),
        'Topo map': LF.tileLayer(usgs('USGSTopo'), { maxNativeZoom: 16, maxZoom: 18, attribution: 'USGS The National Map' })
      };
      const land = LF.tileLayer('https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_SMA_Cached_without_PriUnk/MapServer/tile/{z}/{y}/{x}',
        { maxNativeZoom: 14, maxZoom: 18, opacity: 0.45, attribution: 'Land: BLM Surface Management Agency' });
      // Scroll zooms the map as soon as the pointer is on it (no click needed first). The page scrolls again once the pointer leaves.
      const map = LF.map(mapEl, { scrollWheelZoom: true, zoomSnap: 0.5, wheelPxPerZoomLevel: 90, layers: [base['Satellite']] });
      const ctl = LF.control.layers(base, { 'Public land by agency (BLM)': land }, { collapsed: window.innerWidth < 700 }).addTo(map);
      LF.control.scale({ imperial: true, metric: false }).addTo(map);
      LM = { map, layer: null, unitLayer: null, unit: null };
      if (MIG) addMigLayer(LF, map, ctl);
      if (FIRE) addFireLayer(LF, map, ctl);
      if (SNOW) addSnowLayer(LF, map, ctl);
      if (RANGE) addRangeLayer(LF, map, ctl);
      if (WATER) addWaterLayer(LF, map, ctl);
    }
    const map = LM.map;
    if (LM.layer) map.removeLayer(LM.layer);
    if (LM.unitLayer) map.removeLayer(LM.unitLayer);
    const tipFor = (u) => { const r = rows.get(u); return '<b>' + uname(u).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]) + '</b><br>' + (r ? 'Success ' + pct(r.success, '.1%') + ' · ' + comma(r.hunters) + ' hunters/yr' : 'No ' + MNAME[EP.method] + ' data') + (u === EP.sel ? '' : '<br><i>Click to open its page</i>'); };
    LM.layer = LF.geoJSON(S.geo, {
      filter: (f) => f.properties.unit !== EP.sel,
      style: () => ({ color: '#ffffff', weight: 1.5, opacity: 0.85, fillColor: '#000', fillOpacity: 0.04 }),
      onEachFeature: (f, layer) => {
        layer.bindTooltip(tipFor(f.properties.unit), { sticky: true });
        layer.on('click', () => { select(f.properties.unit); window.scrollTo({ top: 0, behavior: 'smooth' }); });
        layer.on('mouseover', () => layer.setStyle({ weight: 3 })).on('mouseout', () => layer.setStyle({ weight: 1.5 }));
      }
    }).addTo(map);
    LM.unitLayer = LF.geoJSON(feat, { style: () => ({ color: '#E8590C', weight: 4, opacity: 1, fill: false }), interactive: false }).addTo(map);
    // unit numbers on neighbors
    if (LM.labels) map.removeLayer(LM.labels);
    LM.labels = LF.layerGroup(S.geo.features.map((f) => {
      const ll = LF.geoJSON(f).getBounds().getCenter();
      return LF.marker(ll, { interactive: false, icon: LF.divIcon({ className: 'ep-ulabel' + (f.properties.unit === EP.sel ? ' sel' : ''), html: f.properties.unit.replace(/[&<>]/g, ''), iconSize: null }) });
    })).addTo(map);
    if (LM.unit !== EP.sel) { map.fitBounds(LM.unitLayer.getBounds(), { padding: [30, 30] }); LM.unit = EP.sel; }
  }
  // The top-10% trophy units, ranked, each linking to its page, plus a link to rank the whole planner by trophy share.
  function trophyList() {
    const top = [...TROPHY10].filter(([, x]) => x.top).sort((a, b) => a[1].rank - b[1].rank);
    return el('div', { class: 'ep-t10' },
      el('ol', { class: 'ep-t10-list' }, ...top.map(([u, x]) => el('li', { class: u === EP.sel ? 'on' : null },
        u === EP.sel ? el('b', { text: uname(u) }) : el('a', { href: '#' + hashFor(u), text: uname(u) }), el('span', { text: ' ' + pct(x.share) })))),
      el('p', {}, el('a', { href: '../#w=' + EP.method + '&y=' + EP.win + '&s=trophy10', text: 'Rank every ' + lu + ' by ' + SP.trophy + ' ' + SP.male + ' share →' })));
  }
  // Flags from the agency's own rules: CWD, closed areas, motor vehicle rules (pipeline/regs.py).
  function drawFlags() {
    if (!U_.flags) return;
    if (!REGS) { loadRegs().then((d) => { if (d) drawFlags(); }); return; }
    const fl = (REGS.units[EP.sel] || {}).flags || [];
    const good = [];
    const t10 = TROPHY10.get(EP.sel);
    if (t10 && t10.top) good.push(el('details', { class: 'ep-flag ep-good' }, el('summary', { text: '🏆 Top 10% for ' + SP.trophy + ' ' + SP.males }),
      el('p', { text: '#' + t10.rank + ' of ' + t10.of + ' ' + Us + ': ' + pct(t10.share) + ' of ' + comma(Math.round(t10.n)) + ' ' + SP.males + ' taken in ' + T10_YEARS + ' had ' + SP.trophyPts + ', all weapons together (' + Us + ' with at least 30 ' + SP.males + ' measured). From ' + C.name + '\'s own harvest reports.' }),
      ...trophyWarn({ unit: EP.sel, trophy10: t10.share, publicShare: (unitInfo.get(EP.sel) || {}).publicShare }, true).map((w) => el('p', { class: 'ep-twnote', text: '⚑ ' + w })),
      trophyList()));
    else if (t10) good.push(el('details', { class: 'ep-flag ep-neutral' }, el('summary', { text: '🏆 ' + cap(SP.trophy) + ' ' + SP.males + ': #' + t10.rank + ' of ' + t10.of + ' ' + Us }),
      el('p', { text: pct(t10.share) + ' of ' + SP.males + ' taken here in ' + T10_YEARS + ' had ' + SP.trophyPts + '. These ' + Us + ' make the top 10%:' }), trophyList()));
    (RECU[EP.sel] || []).forEach((x) => good.push(el('details', { class: 'ep-flag ep-good' }, el('summary', { text: '📖 Record-book county: ' + x.county + (x.py || x.bc ? ' (' + recShort(x) + ')' : '') }),
      x.py || x.bc ? el('p', { text: x.county + ' County covers ' + pct(x.share) + ' of this ' + lu + '. ' + C.name + '\'s state record book lists ' + [x.py && x.py.n + ' Pope and Young (archery) ' + x.category + ', #' + x.py.rank + ' among ' + C.name + ' counties, ' + x.py.recent + ' since 2000', x.bc && x.bc.n + ' Boone and Crockett ' + x.category + ', #' + x.bc.rank + ', ' + x.bc.recent + ' since 2000'].filter(Boolean).join('; and ') + ' from this county. The book takes in every B&C and P&Y entry from the state; some entries name no county and aren\'t counted.' })
        : el('p', { text: x.county + ' County, which covers ' + pct(x.share) + ' of this ' + lu + ', is #' + x.rank + ' on the Boone and Crockett Club\'s Top 125 trophy counties with ' + x.entries + ' ' + x.category + ' in the records (all-time entries, list published 2012).' }),
      el('p', {}, el('a', { href: x.url, target: '_blank', rel: 'noopener', text: x.py || x.bc ? 'State record book' : 'B&C list' })))));
    U_.flags.replaceChildren(...good, ...fl.map((f) => {
      const d = el('details', { class: 'ep-flag ep-flag-' + f.k }, el('summary', { text: '⚠ ' + f.t }),
        ...f.notes.map((n) => el('p', { text: n })), f.url ? el('p', {}, el('a', { href: f.url, target: '_blank', rel: 'noopener', text: 'Agency details' })) : null);
      return d;
    }));
  }
  // Idaho Access Yes!: private land open to the public through IDFG (pipeline/land.py).
  function drawAccess(info) {
    if (!U_.access) return;
    const ay = info.accessYes || [];
    const fmtD = (iso) => iso ? range(iso, null) : '';
    U_.access.replaceChildren(el('h2', { text: 'Access Yes! properties' }),
      ay.length ? el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' },
        el('thead', {}, el('tr', {}, ...['Property', 'Acres', 'Open', 'Rules'].map((t, i) => el('th', { class: i !== 1 ? 'l' : null, text: t })))),
        el('tbody', {}, ...ay.map((p) => el('tr', {}, el('td', { class: 'l', text: p.name }), el('td', { text: p.acres ? comma(p.acres) : '—' }),
          el('td', { class: 'l', text: p.from || p.to ? fmtD(p.from) + ' – ' + fmtD(p.to) : '—' }),
          el('td', { class: 'l', text: [p.notify ? 'Notify the landowner' : 'No notification', p.noVehicles ? 'no vehicles' : '', p.noCamping ? 'no camping' : ''].filter(Boolean).join(', ') }))))))
        : el('p', { text: 'No Access Yes! properties open for big game overlap this unit.' }),
      el('p', { class: 'ep-cap' }, 'Private land that IDFG has opened to public hunting. Check each property\'s rules and dates before you go: ',
        el('a', { href: 'https://idfg.idaho.gov/ifwis/huntplanner/accessyesguide.aspx', target: '_blank', rel: 'noopener', text: 'IDFG Access Yes! guide' }), '.'));
  }
  // Snow section: a typical season week by week, with low- and big-snow years, and this weapon's general seasons shaded.
  let snowMode = null;
  const SNOW_BC = ['#9FC5A8', '#4E8A63', '#1E4D33'];   // lower, middle, upper third
  const ftf = (v) => d3.format(',')(v) + ' ft';
  const ftr = (r) => d3.format(',')(r[0]) + '–' + ftf(r[1]);
  function drawSnow() {
    if (!U_.snow) return;
    const s = SNOW.units[EP.sel];
    const h2 = el('h2', { text: 'Snow on the ground' });
    if (!s) { U_.snow.replaceChildren(h2, el('p', { class: 'ep-cap', text: 'No snow figures for this ' + lu + '.' })); return; }
    const g = snowGen(EP.sel, EP.method);
    const dl = (rs) => rs.map(([o, c]) => { const a = new Date(o + 'T12:00'), b = new Date(c + 'T12:00'); return snowFmt(a) + '–' + (a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear() ? b.getDate() : snowFmt(b)); }).join(', ');
    const first = (t, arr) => (arr || s.s).findIndex((v) => v != null && v >= t);
    const B = s.b || null;
    if (!snowMode || (snowMode === 'b' && !B)) snowMode = 's';
    let lead;
    if (g) {
      lead = cap(MNAME[EP.method]) + ' general season (' + dl(g.dates) + '): in a typical year ' + g.s + '% of this ' + lu + ' has 6 inches or more of snow on the ground, ' + g.sl + '% in a low-snow year and ' + g.sh + '% in a big-snow year. Average depth across the ' + lu + ': ' + g.d + ' in (' + g.dh + ' in in a big-snow year).' + (B && g.hs != null ? ' In the upper third of the ' + lu + ' (above ' + ftf(B.ft[2][0]) + '), it\'s ' + g.hs + '% (' + g.hsh + '% in a big-snow year).' : '') + (g.part ? ' Only the days from September through December are counted.' : '');
    } else {
      const q = first(25), hf = first(50);
      lead = q < 0 ? 'Even in late December, less than a quarter of this ' + lu + ' typically has 6 inches of snow on the ground.'
        : 'In a typical year, a quarter of this ' + lu + ' has 6+ inches of snow by the week of ' + snowFmt(snowDay(7 * q)) + (hf >= 0 ? ', and half of it by the week of ' + snowFmt(snowDay(7 * hf)) : '') + '.';
      if (B) { const hh = first(50, B.s[2]); lead += hh >= 0 ? ' The upper third (above ' + ftf(B.ft[2][0]) + ') is usually half under snow by the week of ' + snowFmt(snowDay(7 * hh)) + '.' : ' Even the upper third (above ' + ftf(B.ft[2][0]) + ') usually stays mostly clear through December.'; }
      if (!SNOW_SEASON) lead += ' Lay your hunt dates over the chart below.';
    }
    const modes = el('div', { class: 'ep-seg', role: 'group', 'aria-label': 'Snow measure' }, ...[['s', '6+ in snow'], ...(B ? [['b', 'By elevation']] : []), ['d', 'Average depth']].map(([k, t]) => {
      const b = el('button', { type: 'button', 'aria-pressed': String(snowMode === k), class: snowMode === k ? 'on' : null, text: t });
      b.addEventListener('click', () => { snowMode = k; drawSnow(); });
      return b;
    }));
    const box = el('div', { class: 'ep-snowchart' });
    U_.snow.replaceChildren(h2, el('p', { class: 'ep-take', text: lead }), el('div', { class: 'ep-controls ep-rtabs' }, modes), box,
      snowMode === 'b' ? el('div', { class: 'ep-firekey' }, ...['Lower', 'Middle', 'Upper'].map((t, i) => el('span', {}, el('i', { style: 'background:' + SNOW_BC[i] }), t + ' third, ' + ftr(B.ft[i])))) : null,
      el('p', { class: 'ep-cap', text: snowMode === 'b' ? 'Each line is the share of that third of the ' + lu + ' (by elevation) with 6+ inches of snow in a typical year (the middle of ' + SNOW.years[0] + '–' + SNOW.years[1] + ').' + (g ? ' Shaded: this ' + lu + '\'s ' + MNAME[EP.method].toLowerCase() + ' general season.' : '') + ' From NOAA\'s SNODAS snow model (about 1 km squares, every second day) and USGS elevation. Not a forecast.' : 'The line is a typical year (the middle of ' + SNOW.years[0] + '–' + SNOW.years[1] + '); the band runs from a low-snow year to a big-snow year (the 20th and 80th percentiles).' + (g ? ' Shaded: this ' + lu + '\'s ' + MNAME[EP.method].toLowerCase() + ' general season.' : '') + ' Figures are for the whole ' + lu + ': the high country gets snow weeks before the valleys, so ' + (/^[aeiou]/i.test(lu) ? 'an ' : 'a ') + lu + ' with a fifth of its ground under snow may have its top end snowed in. From NOAA\'s SNODAS snow model (about 1 km squares, every second day). Not a forecast.' }));
    const W = Math.max(280, box.clientWidth || 600), H = 220, m = { t: 12, r: 12, b: 26, l: 40 };
    const x = d3.scaleLinear([0, 121], [m.l, W - m.r]);
    const k = snowMode === 'b' ? 's' : snowMode, lo = k === 's' ? s.sl : s.dl, hi = k === 's' ? s.sh : s.dh, mid = s[k];
    const top = k === 's' ? 100 : Math.max(2, d3.max(hi.filter((v) => v != null)) || 2);
    const y = d3.scaleLinear([0, top], [H - m.b, m.t]).nice();
    const svg = d3.select(box).append('svg').attr('viewBox', [0, 0, W, H]).attr('width', W).attr('height', H).attr('role', 'img')
      .attr('aria-label', (k === 's' ? 'Share of the ' + lu + ' with 6+ inches of snow' : 'Average snow depth') + ', week by week, September to December');
    if (g) g.dates.forEach(([o, c]) => {
      const off = (d) => Math.round((new Date(2001, +d.slice(5, 7) - 1, +d.slice(8, 10)) - new Date(2001, 8, 1)) / 864e5);
      let a = off(o), b = c.slice(0, 4) !== o.slice(0, 4) ? 121 : off(c);
      a = Math.max(0, a); b = Math.min(121, b);
      if (b >= a) svg.append('rect').attr('x', x(a)).attr('width', Math.max(2, x(b + 1) - x(a))).attr('y', m.t).attr('height', H - m.b - m.t).attr('fill', 'var(--blaze)').attr('opacity', 0.14);
    });
    const months = [0, 30, 61, 91];
    svg.append('g').attr('transform', 'translate(0,' + (H - m.b) + ')').call(d3.axisBottom(x).tickValues(months).tickFormat((d) => d3.timeFormat('%b 1')(snowDay(d))).tickSizeOuter(0));
    svg.append('g').attr('transform', 'translate(' + m.l + ',0)').call(d3.axisLeft(y).ticks(5).tickFormat((v) => k === 's' ? v + '%' : v + '″'));
    const pts = mid.map((v, i) => ({ i, xd: Math.min(7 * i + 3, 121), v, lo: lo[i], hi: hi[i] })).filter((p) => p.v != null);
    const ln = d3.line().defined((p) => p.v != null).x((p) => x(p.xd)).y((p) => y(p.v)).curve(d3.curveMonotoneX);
    if (snowMode === 'b') {
      B.s.forEach((arr, b) => svg.append('path').datum(arr.map((v, i) => ({ xd: Math.min(7 * i + 3, 121), v })))
        .attr('fill', 'none').attr('stroke', SNOW_BC[b]).attr('stroke-width', 2.5).attr('d', ln));
    } else {
      svg.append('path').datum(pts).attr('fill', 'var(--spruce-2)').attr('opacity', 0.18)
        .attr('d', d3.area().x((p) => x(p.xd)).y0((p) => y(p.lo)).y1((p) => y(p.hi)).curve(d3.curveMonotoneX));
      svg.append('path').datum(pts).attr('fill', 'none').attr('stroke', 'var(--spruce-2)').attr('stroke-width', 2.5).attr('d', ln);
    }
    const dot = svg.append('circle').attr('r', 4).attr('fill', 'var(--spruce-2)').style('display', 'none');
    const tip = d3.select(box).append('div').attr('class', 'ep-tip').style('display', 'none');
    const show = (ev) => {
      const [mx] = d3.pointer(ev, svg.node()), sx = mx * W / svg.node().getBoundingClientRect().width;
      const p = d3.least(pts, (q) => Math.abs(x(q.xd) - sx));
      if (!p) return;
      dot.style('display', snowMode === 'b' ? 'none' : null).attr('cx', x(p.xd)).attr('cy', y(p.v));
      tip.style('display', null).style('left', Math.min(W - 230, Math.max(0, x(p.xd) * svg.node().getBoundingClientRect().width / W - 110)) + 'px').style('top', '0px').html('');
      tip.append('b').text('Week of ' + snowWkLabel(p.i));
      if (snowMode === 'b') {
        ['Lower', 'Middle', 'Upper'].forEach((t, b) => tip.append('div').text(t + ' third (' + ftr(B.ft[b]) + '): 6+ in on ' + (B.s[b][p.i] ?? '—') + '%, avg ' + (B.d[b][p.i] ?? '—') + ' in'));
        return;
      }
      tip.append('div').text('6+ in of snow on ' + s.s[p.i] + '% of the ' + lu + ' (low year ' + s.sl[p.i] + '%, big year ' + s.sh[p.i] + '%)');
      tip.append('div').text('Average depth ' + s.d[p.i] + ' in (low year ' + s.dl[p.i] + ', big year ' + s.dh[p.i] + ')');
    };
    svg.append('rect').attr('x', m.l).attr('y', 0).attr('width', W - m.l - m.r).attr('height', H).attr('fill', 'transparent')
      .on('pointermove', show).on('pointerdown', show).on('pointerleave', () => { dot.style('display', 'none'); tip.style('display', 'none'); });
  }
  // Wildfire section: how much of the unit burned, by age, and the biggest fires (NIFC perimeters).
  const FIRE_COL = { fresh: '#E53935', forage: '#FB8C00', older: '#A1887F' };
  const FIRE_NAME = { fresh: 'Fresh burns', forage: 'Forage years', older: 'Older burns' };
  const fireBand = (y) => !FB ? null : y >= FB.fresh[0] ? 'fresh' : y >= FB.forage[0] ? 'forage' : 'older';
  function drawFire() {
    const f = fireOf(EP.sel);
    const total = f.fresh + f.forage + f.older;
    const bar = el('div', { class: 'ep-firebar', role: 'img', 'aria-label': 'Share of the ' + lu + ' burned by age' },
      ...['fresh', 'forage', 'older'].map((k) => { const i = el('i'); i.style.width = (100 * f[k]) + '%'; i.style.background = FIRE_COL[k]; return i; }));
    const key = el('div', { class: 'ep-firekey' }, ...['fresh', 'forage', 'older'].map((k) => el('span', {}, el('i', { style: 'background:' + FIRE_COL[k] }), FIRE_NAME[k] + ' (' + fspan(k) + '): ' + pct(f[k]))));
    const lead = !total ? 'No fires of 100 acres or more have burned in this ' + lu + ' since ' + FIRE.first + '.'
      : pct(total) + ' of this ' + lu + ' has burned since ' + FIRE.first + ': ' + pct(f.forage) + ' in the forage years (' + fspan('forage') + ')' + (f.fresh ? ', ' + pct(f.fresh) + ' in fresh burns (' + fspan('fresh') + ')' : '') + '.';
    U_.fire.replaceChildren(...[el('h2', { text: 'Wildfire history' }),
      el('p', { class: 'ep-take', text: lead }), total ? bar : null, total ? key : null,
      f.fires.length ? el('div', { class: 'ep-tablewrap' }, el('table', { 'aria-label': 'Largest fires in this ' + lu },
        el('thead', {}, el('tr', {}, ...['Fire', 'Year', 'Acres in this ' + lu].map((t, i) => el('th', { class: i ? null : 'l', text: t })))),
        el('tbody', {}, ...f.fires.map(([n, y, a]) => el('tr', {}, el('td', { class: 'l' }, el('i', { class: 'ep-firedot', style: 'background:' + FIRE_COL[fireBand(y)] }), n), el('td', { text: String(y) }), el('td', { text: comma(a) })))))) : null,
      f.nFires > f.fires.length ? el('p', { class: 'ep-sub', text: 'The ' + f.fires.length + ' largest of ' + f.nFires + ' fires that reached this ' + lu + '.' }) : null,
      el('p', { class: 'ep-cap', text: 'Each acre counts once, in its most recent burn. Fresh burns are often still bare, closed or full of deadfall. Three to ten years after a fire, grass and shrubs usually come back strong, and elk and deer tend to use burns heavily; after that, regrowing trees slowly close it in. Burn severity varies a lot inside a perimeter. Fires of 100 acres or more, from the ' + FIRE.source + '. Turn on the wildfire layer on the map above to see where they burned.' })].filter(Boolean));
  }
  // The fire perimeters for the satellite map, loaded once when a unit page opens.
  let fireMapP = null;
  const fireMap = () => fireMapP || (fireMapP = fetch('/data/fire-' + AREAKEY + '-map.json').then((r) => r.ok ? r.json() : null).catch(() => null));
  function addFireLayer(LF, map, ctl) {
    fireMap().then((gj) => {
      if (!gj || !gj.features || !LM || LM.map !== map) return;
      map.createPane('ep-fire').style.zIndex = 345;
      const lay = LF.geoJSON(gj, {
        pane: 'ep-fire',
        style: (f) => { const c = FIRE_COL[fireBand(f.properties.y)]; return { color: c, weight: 1, opacity: 0.9, fillColor: c, fillOpacity: 0.28 }; },
        onEachFeature: (f, layer) => layer.bindTooltip(f.properties.n + ' fire, ' + f.properties.y, { sticky: true })
      });
      const legend = LF.control({ position: 'bottomright' });
      legend.onAdd = () => {
        const d = LF.DomUtil.create('div', 'ep-miglegend');
        d.innerHTML = '<b>Wildfires (NIFC)</b>' + ['fresh', 'forage', 'older'].map((k) => '<span><i style="background:' + FIRE_COL[k] + '"></i>' + FIRE_NAME[k] + ' ' + fspan(k) + '</span>').join('');
        return d;
      };
      ctl.addOverlay(lay, 'Wildfires since ' + FIRE.first + ' (1,000+ acres)');
      map.on('overlayadd', (e) => { if (e.layer === lay) legend.addTo(map); });
      map.on('overlayremove', (e) => { if (e.layer === lay) legend.remove(); });
      if (fireOf(EP.sel).fresh + fireOf(EP.sel).forage >= 0.05) lay.addTo(map);   // on by default where recent burns matter
    });
  }
  // Water layer: springs (small blue dots) and named wallows (larger tan dots), loaded when turned on.
  let waterMapP = null;
  function addWaterLayer(LF, map, ctl) {
    if (!map.getPane('ep-water')) map.createPane('ep-water').style.zIndex = 450;
    const ren = LF.canvas({ pane: 'ep-water' });
    const lay = LF.layerGroup();
    const legend = LF.control({ position: 'bottomright' });
    legend.onAdd = () => {
      const d = LF.DomUtil.create('div', 'ep-miglegend');
      d.innerHTML = '<b>Water (USGS)</b><span><i style="background:#29B6F6;border-radius:50%"></i>Spring or seep</span><span><i style="background:#D7A86E;border-radius:50%"></i>Named wallow</span>';
      return d;
    };
    ctl.addOverlay(lay, 'Springs and wallows (USGS)');
    map.on('overlayadd', (e) => {
      if (e.layer !== lay) return;
      legend.addTo(map);
      (waterMapP || (waterMapP = fetch('/data/water-' + AREAKEY + '-map.json?v=' + WATER.built).then((x) => x.ok ? x.json() : null).catch(() => null))).then((w) => {
        if (!w || lay.getLayers().length) return;
        for (const [x, y, n] of w.springs) LF.circleMarker([y, x], { renderer: ren, radius: 3, weight: 1, color: '#0B4F6C', fillColor: '#29B6F6', fillOpacity: 0.95 })
          .bindTooltip(n >= 0 ? w.names[n] : 'Spring or seep (unnamed)').addTo(lay);
        for (const [x, y, n] of w.wallows) LF.circleMarker([y, x], { renderer: ren, radius: 6, weight: 1.5, color: '#5D4037', fillColor: '#D7A86E', fillOpacity: 0.95 })
          .bindTooltip(n + ' (named wallow)').addTo(lay);
      });
    });
    map.on('overlayremove', (e) => { if (e.layer === lay) legend.remove(); });
  }
  // Seasonal range section and map layer.
  function drawRange() {
    const r = rangeOf(EP.sel), disp = { ...r };
    if (disp.dist) disp.dist = Math.max(0, r.dist - (r.winter || 0) - (r.crucial || 0));   // winter range lies inside the general range
    const cls = RANGE.classes.filter((c) => disp[c]);
    const tot = d3.sum(cls, (c) => disp[c]);
    const bar = el('div', { class: 'ep-firebar', role: 'img', 'aria-label': 'Share of the ' + lu + ' by seasonal range' },
      ...cls.map((c) => { const i = el('i'); i.style.width = (100 * disp[c]) + '%'; i.style.background = RANGE_COL[c]; return i; }));
    const key = el('div', { class: 'ep-firekey' }, ...cls.map((c) => el('span', {}, el('i', { style: 'background:' + RANGE_COL[c] }), RANGE.names[c] + (c === 'dist' && (r.winter || r.crucial) ? ' (outside winter range)' : '') + ': ' + pct(disp[c]))));
    const f = rFall(EP.sel), w = rWin(EP.sel);
    const lead = !tot ? RANGE.agency + ' maps no ' + SP.singular + ' seasonal range in this ' + lu + '.'
      : RANGE_FALL === 'General range' ? pct(f) + ' of this ' + lu + ' is general ' + SP.singular + ' range' + (w ? ', and ' + pct(w) + ' is winter range' : '') + '.' + (tot < 0.98 ? ' The rest (' + pct(Math.max(0, 1 - tot)) + ') isn\'t mapped as ' + SP.singular + ' range.' : '')
      : RANGE_WIN === 'Concentration area' ? cls.map((c) => pct(r[c]) + ' ' + RANGE.names[c].toLowerCase()).join(', ').replace(/^(.)/, (m) => m.toUpperCase()) + ' (share of this ' + lu + ', as WDFW maps them).'
      : !RANGE_FALL ? pct(w) + ' of this ' + lu + ' is mapped ' + SP.singular + ' winter range.'
      : pct(f) + ' of this ' + lu + ' is ' + SP.singular + ' range in the fall (spring–fall or yearlong range) and ' + pct(w) + ' is winter range' + (r.crucial ? ', including ' + pct(r.crucial) + ' crucial winter range' : '') + '.' + (r.year ? ' Yearlong range (' + pct(r.year) + ') counts toward both.' : '') + (tot < 0.98 ? ' The rest (' + pct(Math.max(0, 1 - tot)) + ') isn\'t mapped as ' + SP.singular + ' range.' : '');
    U_.range.replaceChildren(...[el('h2', { text: 'Seasonal range' }), el('p', { class: 'ep-take', text: lead }), tot ? bar : null, tot ? key : null,
      el('p', { class: 'ep-cap', text: RANGE.note + ' Outlines are generalized by ' + RANGE.agency + ' from surveys, collar studies and biologists\' judgement (' + RANGE.source + '), not where any one animal is. Turn on the seasonal range layer on the map above to see where they lie.' })].filter(Boolean));
  }
  let rangeMapP = null;
  function addRangeLayer(LF, map, ctl) {
    if (!map.getPane('ep-range')) map.createPane('ep-range').style.zIndex = 335;
    const lay = LF.geoJSON(null, { pane: 'ep-range', interactive: false,
      style: (f) => ({ color: RANGE_COL[f.properties.c], weight: 1, opacity: 0.8, fillColor: RANGE_COL[f.properties.c], fillOpacity: 0.3 }) });
    const legend = LF.control({ position: 'bottomright' });
    legend.onAdd = () => {
      const d = LF.DomUtil.create('div', 'ep-miglegend');
      d.innerHTML = '<b>Seasonal range</b>' + RANGE.classes.map((c) => '<span><i style="background:' + RANGE_COL[c] + '"></i>' + RANGE.names[c] + '</span>').join('');
      return d;
    };
    ctl.addOverlay(lay, 'Seasonal range (' + (RANGE.short || RANGE.agency) + ')');
    map.on('overlayadd', (e) => {
      if (e.layer !== lay) return;
      legend.addTo(map);
      (rangeMapP || (rangeMapP = fetch('/data/range-' + code + '-map.json?v=' + RANGE.built).then((x) => x.ok ? x.json() : null).catch(() => null)))
        .then((gj) => { if (gj && !lay.getLayers().length) lay.addData(gj); });
    });
    map.on('overlayremove', (e) => { if (e.layer === lay) legend.remove(); });
  }
  // Snow layer for the satellite map: where 6+ in of snow usually is, week by week, with a slider.
  let snowMetaP = null, snowWeek = null;
  const snowMeta = () => snowMetaP || (snowMetaP = fetch('/data/snowmap/meta.json').then((r) => r.ok ? r.json() : null).catch(() => null));
  const snowWeekOf = (g) => {   // the middle of this weapon's first general season, inside Sep–Dec
    const off = (d) => Math.round((new Date(2001, +d.slice(5, 7) - 1, +d.slice(8, 10)) - new Date(2001, 8, 1)) / 864e5);
    const [o, c] = g.dates[0];
    const a = Math.max(0, off(o)), b = c.slice(0, 4) !== o.slice(0, 4) ? 121 : Math.min(121, off(c));
    return b < a ? SNOW_WK : Math.min(17, Math.floor((a + b) / 2 / 7));
  };
  function addSnowLayer(LF, map, ctl) {
    snowMeta().then((m) => {
      if (!m || !LM || LM.map !== map) return;
      if (!map.getPane('ep-snow')) map.createPane('ep-snow').style.zIndex = 340;
      if (snowWeek == null) { const g = snowGen(EP.sel, EP.method); snowWeek = g ? snowWeekOf(g) : SNOW_WK; }
      const img = (w) => '/data/snowmap/w' + String(w).padStart(2, '0') + '.png?v=' + SNOW.built;
      const lay = LF.imageOverlay(img(snowWeek), m.bounds, { pane: 'ep-snow', interactive: false });
      const box = LF.control({ position: 'topleft' });
      box.onAdd = () => {
        const d = LF.DomUtil.create('div', 'ep-miglegend ep-snowctl');
        const lab = el('div', { class: 'ep-snowwk', text: 'Week of ' + snowWkLabel(snowWeek) });
        const r = el('input', { type: 'range', min: 0, max: m.weeks - 1, step: 1, value: snowWeek, 'aria-label': 'Week' });
        r.addEventListener('input', () => { snowWeek = +r.value; lab.textContent = 'Week of ' + snowWkLabel(snowWeek); lay.setUrl(img(snowWeek)); });
        d.append(el('b', { text: 'Typical snow depth' }), lab, r,
          ...[['1–6 in', 0], ['6–12 in', 1], ['12–24 in', 2], ['24 in or more', 3]].map(([t, i]) => el('span', {}, el('i', { style: 'opacity:1;background:' + m.classes[i][1].replace('rgba', 'rgb').replace(/,\s*[\d.]+\)$/, ')') }), t)),
          el('div', { class: 'ep-sub', text: 'Typical year, ' + m.years[0] + '–' + m.years[1] + ' (NOAA SNODAS)' }));
        LF.DomEvent.disableClickPropagation(d); LF.DomEvent.disableScrollPropagation(d);
        return d;
      };
      ctl.addOverlay(lay, 'Typical snow depth by week');
      map.on('overlayadd', (e) => { if (e.layer === lay) box.addTo(map); });
      map.on('overlayremove', (e) => { if (e.layer === lay) box.remove(); });
    });
  }
  // Migration section: USGS-mapped herds that use this unit.
  function drawMigration() {
    const m = migOf(EP.sel), spn = MIG.species, n = MIG.herds.length;
    const vol = (h) => el('a', { href: h.url, target: '_blank', rel: 'noopener', text: h.source ? h.source + ' designated corridor' : 'USGS vol. ' + h.volume });
    const about = el('p', { class: 'ep-cap', text: 'Winter range is where collared ' + spn + ' spent the winter; corridors are the paths they took between summer and winter range (shaded low, medium and high use by the share of animals); stopovers are places they lingered to feed along the way. These maps come from GPS collars on particular herds, and only ' + n + ' ' + spn + ' herd' + (n === 1 ? '' : 's') + ' in or next to ' + C.name + ' have been mapped so far, so a ' + lu + ' with no herd listed can still hold migrating or wintering ' + SP.plural + '. Winter range often has seasonal closures: check the regulations and the land manager.' });
    if (!m) {
      U_.mig.replaceChildren(el('h2', { text: 'Migration' }),
        el('p', { text: 'None of the ' + n + ' ' + MIGBY() + '-mapped ' + spn + ' herds in ' + C.name + ' (' + MIG.herds.map((h) => h.name).join(', ') + ') use this ' + lu + '.' }), about);
      return;
    }
    const lead = [migPct(m.wc) + ' of this ' + lu + ' is mapped ' + spn + ' winter range or migration corridor'];
    if (m.winter > 0) lead.push(migPct(m.winter) + ' is winter range');
    if (m.corridor > 0) lead.push(migPct(m.corridor) + ' is corridor' + (m.high > 0 ? ' (' + migPct(m.high) + ' high use)' : ''));
    if (m.stopover > 0) lead.push(migPct(m.stopover) + ' is stopover habitat');
    const names = m.herds.map((r) => MIG.herds[r.h].name);
    const usedBy = 'Used by the ' + (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + ' herds' : names[0] + ' herd') + '.';
    const head = el('tr', {}, ...['Herd', 'Winter range', 'Corridor', 'Stopovers', 'Data'].map((t, i) => el('th', { class: i === 0 ? 'l' : null, text: t })));
    const cell = (h, r, k, kind) => el('td', { text: h.kinds.includes(kind) ? migPct(r[k] || 0) : 'Not mapped' });
    const body = el('tbody', {}, ...m.herds.map((r) => {
      const h = MIG.herds[r.h];
      return el('tr', {}, el('td', { class: 'l', text: herdName(h) }), cell(h, r, 'w', 'winter'), cell(h, r, 'c', 'corridor'), cell(h, r, 's', 'stopover'), el('td', {}, vol(h)));
    }));
    U_.mig.replaceChildren(el('h2', { text: 'Migration' }),
      el('p', { class: 'ep-take', text: lead[0] + (lead.length > 1 ? ': ' + lead.slice(1).join(', ') : '') + '. ' + usedBy }),
      el('p', { class: 'ep-cap', text: 'Share of the ' + lu + '\'s area that each herd uses. A herd is listed when its mapped habitat covers at least ' + MIG.minKm2 + ' km² of the ' + lu + '. ' + (!m.winter && MIG.herds.every((h) => !h.kinds.includes('winter')) ? 'Winter range hasn\'t been released for these herds. ' : '') + 'Turn on the migration layer on the map above to see where.' }),
      el('div', { class: 'ep-tablewrap' }, el('table', { 'aria-label': 'Migration herds in this ' + lu }, el('thead', {}, head), body)),
      about);
  }
  // The migration layer for the satellite map, loaded once when a unit page opens.
  let migMapP = null;
  const migMap = () => migMapP || (migMapP = fetch(dataUrl.replace('.json', '-migration-map.json')).then((r) => r.ok ? r.json() : null).catch(() => null));
  const MIG_COL = { winter: '#4FC3F7', stopover: '#FFE14D', 1: '#F8A5C8', 2: '#EE5A9C', 3: '#C2185B' };
  const MIG_NAME = { winter: 'winter range', stopover: 'stopover', 1: 'corridor, low use', 2: 'corridor, medium use', 3: 'corridor, high use' };
  function addMigLayer(LF, map, ctl) {
    migMap().then((gj) => {
      if (!gj || !gj.features || !gj.features.length || !LM || LM.map !== map) return;
      map.createPane('ep-mig').style.zIndex = 350;   // under the unit outlines, above the photos
      const kindOf = (p) => p.t === 'corridor' ? (p.l || 1) : p.t;
      const lay = LF.geoJSON(gj, {
        pane: 'ep-mig',
        style: (f) => { const k = kindOf(f.properties); return { color: MIG_COL[k], weight: f.properties.t === 'stopover' ? 1.2 : 0.6, opacity: 0.9, fillColor: MIG_COL[k], fillOpacity: f.properties.t === 'winter' ? 0.32 : f.properties.t === 'stopover' ? 0.45 : 0.28 + 0.08 * (f.properties.l || 1) }; },
        onEachFeature: (f, layer) => { const h = MIG.herds[f.properties.h]; if (h) layer.bindTooltip(herdName(h) + ' ' + MIG.species + ': ' + MIG_NAME[kindOf(f.properties)], { sticky: true }); }
      });
      const legend = LF.control({ position: 'bottomright' });
      legend.onAdd = () => {
        const d = LF.DomUtil.create('div', 'ep-miglegend');
        d.innerHTML = '<b>' + cap(MIG.species) + ' migration (' + MIGBY() + ')</b>' + ['winter', 3, 2, 1, 'stopover'].map((k) => '<span><i style="background:' + MIG_COL[k] + '"></i>' + cap(MIG_NAME[k]) + '</span>').join('');
        return d;
      };
      const label = cap(MIG.species) + ' migration: winter range, corridors, stopovers (' + MIGBY() + ')';
      ctl.addOverlay(lay, label);
      map.on('overlayadd', (e) => { if (e.layer === lay) legend.addTo(map); });
      map.on('overlayremove', (e) => { if (e.layer === lay) legend.remove(); });
      LM.mig = lay;
      if (migOf(EP.sel)) lay.addTo(map);   // on by default where the unit has migration habitat
    });
  }
  function drawUnitMapSvg() {
    const box = U_.map;
    const feat = S.geo.features.find((f) => f.properties.unit === EP.sel);
    const k = 'success';
    U_.mapTitle.textContent = uname(EP.sel) + ' and its neighbors: success, ' + MNAME[EP.method] + ', ' + W_SHORT[EP.win];
    box.replaceChildren();
    if (!feat) { box.textContent = 'No map outline for this ' + lu + '.'; return; }
    const rows = new Map(unitStats.filter((r) => r.method === EP.method && r.win === EP.win).map((r) => [r.unit, r]));
    const css = getComputedStyle(document.documentElement);
    const stops = [1, 2, 3, 4, 5].map((i, n) => css.getPropertyValue('--map-' + i).trim() || ['#EEF3E0', '#BCD8A4', '#6FA77E', '#2C6B52', '#0F3A2C'][n]);
    const vals = [...rows.values()].filter((r) => r.hunters >= 25).map((r) => r[k]).filter((v) => v != null);
    const max = d3.max(vals) || 1;
    const color = d3.scaleSequential(d3.interpolateRgbBasis(stops)).domain([0, max]).clamp(true);
    const W = Math.max(280, box.clientWidth), H = Math.round(Math.min(W * 0.62, 560));
    const [[x0, y0], [x1, y1]] = d3.geoBounds(S.geo);
    const proj = d3.geoConicConformal().parallels([y0 + (y1 - y0) / 6, y1 - (y1 - y0) / 6]).rotate([-(x0 + x1) / 2, 0])
      .fitExtent([[W * 0.25, H * 0.18], [W * 0.75, H * 0.82]], feat);
    const path = d3.geoPath(proj);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img')
      .attr('aria-label', 'Map of ' + uname(EP.sel) + ' and the ' + Us + ' around it.');
    const cid = 'ep-uclip-' + code;
    svg.append('defs').append('clipPath').attr('id', cid).append('rect').attr('width', W).attr('height', H).attr('rx', 6);
    const g = svg.append('g').attr('clip-path', `url(#${cid})`);
    const tip = d3.select(box).append('div').attr('class', 'ep-tip').style('display', 'none');
    const near = S.geo.features.filter((f) => { const b = path.bounds(f); return b[1][0] > 0 && b[0][0] < W && b[1][1] > 0 && b[0][1] < H; });
    g.append('rect').attr('width', W).attr('height', H).style('fill', 'var(--color-bg)');
    g.selectAll('path.n').data(near).join('path').attr('class', 'n').attr('d', path)
      .style('fill', (f) => { const r = rows.get(f.properties.unit); return r && r[k] != null ? color(r[k]) : 'var(--map-empty)'; })
      .style('stroke', 'var(--color-panel)').style('stroke-width', 1.2).style('cursor', (f) => f.properties.unit === EP.sel ? 'default' : 'pointer')
      .on('pointerenter pointermove', (ev, f) => {
        const r = rows.get(f.properties.unit);
        tip.style('display', null).html('');
        tip.append('div').append('b').text(uname(f.properties.unit));
        if (EP.mode === 'd' && REGS && REGS.units[f.properties.unit]) {
          const hs = REGS.units[f.properties.unit].hunts.map(H_).filter(Boolean)
            .map((h) => ({ h, o: MY.res === 'nr' && h.draw && h.draw.nrApps ? Math.min(1, (h.draw.nrDrew || 0) / h.draw.nrApps) : huntOdds(h) }))
            .filter((x) => x.o != null).sort((x, y) => y.o - x.o);
          tip.append('div').attr('class', 'ep-tipodds').text(hs.length ? 'Best odds: ' + oneIn(hs[0].o) + (MY.res === 'nr' ? ' (nonresident)' : '') : 'No draw odds here');
          hs.slice(0, 3).forEach((x) => tip.append('div').text(oneIn(x.o) + ' · ' + x.h.num + ' ' + (x.h.name || '')));
        }
        else tip.append('div').text(r ? 'Success ' + pct(r.success, '.1%') + ' · ' + comma(r.hunters) + ' hunters/yr' : 'No ' + MNAME[EP.method] + ' data');
        if (f.properties.unit !== EP.sel) tip.append('div').text('Tap to open its page');
        tipAt(tip, ev, box, 70);
      })
      .on('pointerleave', () => tip.style('display', 'none'))
      .on('click', (ev, f) => { if (f.properties.unit !== EP.sel) { tip.style('display', 'none'); select(f.properties.unit); window.scrollTo({ top: 0, behavior: 'smooth' }); } });
    if (S.split) g.append('path').datum(S.split).attr('d', path).style('fill', 'none').style('stroke', 'var(--color-fg)').style('stroke-width', 1.4).style('stroke-opacity', 0.5).style('pointer-events', 'none');
    g.append('path').datum(feat).attr('d', path).style('fill', 'none').style('stroke', 'var(--blaze)').style('stroke-width', 4).style('stroke-linejoin', 'round').style('pointer-events', 'none');
    const darkFill = (v) => v != null && d3.lab(color(v)).l < 55;
    g.selectAll('text').data(near.filter((f) => path.area(f) > 900)).join('text')
      .attr('transform', (f) => { const c = path.centroid(f); return `translate(${c[0]},${c[1]})`; })
      .attr('text-anchor', 'middle').attr('dy', '0.35em').style('pointer-events', 'none')
      .style('font-size', (f) => f.properties.unit === EP.sel ? '18px' : '12px').style('font-weight', (f) => f.properties.unit === EP.sel ? 700 : 500)
      .style('fill', (f) => { const r = rows.get(f.properties.unit); return r && darkFill(r[k]) ? '#fff' : 'var(--color-fg)'; })
      .text((f) => f.properties.unit);
  }

  const safe = (fn) => { try { fn(); } catch (e) { console.error(e); } };
  function redraw() {
    if (VIEW === 'hunt') { safe(drawHunt); return; }
    saveHash();
    if (VIEW === 'unit') { [drawUnit, drawTrend].forEach(safe); return; }
    root.classList.toggle('ep-mode-d', EP.mode === 'd');
    safe(drawCost);
    if (EP.mode === 'd') { safe(drawPermits); return; }
    [drawText, drawTables, drawMap, drawScatter, drawTrend].forEach(safe);
  }

  // ---------- draw-hunt view of the planner: special permits (WA) / controlled hunts (ID) ----------
  const WA_CATS = [   // WDFW's special permit categories, named and ordered as in the hunting pamphlet's category table
    ['Quality Deer Hunt', 'Quality Deer'], ['Buck Deer Hunt', 'Buck Deer'], ['Antlerless Deer Hunt', 'Antlerless Deer'], ['Second Deer Hunt', 'Second Deer'],
    ['Youth Deer Hunt', 'Deer - Youth Hunters'], ['Deer Hunters 65 Years and Over', 'Deer Hunters - 65 and Over'], ['Deer Hunters with Disabilities', 'Deer - Disabled Hunters'],
    ['Master Hunter Deer Hunt', 'Deer - Master Hunters'],
    ['Quality Elk Hunt', 'Quality Elk'], ['Bull Elk Hunt', 'Bull Elk'], ['Antlerless Elk Hunt', 'Antlerless Elk'], ['Youth Elk Hunt', 'Elk - Youth Hunters'],
    ['Elk Hunters 65 Years And Older', 'Elk - Hunters 65 and Over'], ['Elk Hunters with Disabilities', 'Elk - Disabled Hunters'], ['Master Hunter Elk Hunt', 'Elk - Master Hunters']];
  const WA_CAT_NAME = Object.fromEntries(WA_CATS), WA_CAT_ORDER = WA_CATS.map((x) => x[0]);
  const PF = { w: '', sex: '', open: true, unit: '', sort: 'fit', dir: 'desc', q: '', pts: '', pri: '', cat: '' };
  const sexOf = (legal) => /antlerless|cow|doe/i.test(legal || '') && !/or antlered|either/i.test(legal || '') ? 'f' : /any elk|any deer|either|or antlered/i.test(legal || '') ? 'a' : 'm';
  // Hunts with no single weapon: "All Methods" (any legal weapon) fits every weapon; "Short-Range Weapons" and
  // "Archery or Muzzleloader" fit archery and muzzleloader.
  const wFits = (h, w) => h.w === w || (!h.w && (/all methods|any/i.test(h.method || '') || (/short-range|archery or muzzleloader/i.test(h.method || '') && (w === 'archery' || w === 'muzzleloader'))));
  // A hunt's draw and harvest figures over the averaging window picked above (h.hist holds every season on record).
  // Draw and harvest each use the window's most recent seasons that have them; hunts without history keep their latest.
  const winCache = new Map();
  function huntWin(h) {
    const key = h.num + '|' + EP.win;
    if (winCache.has(key)) return winCache.get(key);
    let out = h;
    if (h.hist) {
      const n = +EP.win, ys = Object.keys(h.hist).map(Number).sort((a, b) => b - a);
      const take = (f) => { const have = ys.filter((y) => f(h.hist[y])); if (!have.length) return []; return have.filter((y) => y > have[0] - n); };
      const dy = take((e) => e.a), hy = take((e) => e.h);
      const S_ = (yrs, k) => d3.sum(yrs, (y) => h.hist[y][k] || 0);
      const span = (yrs) => yrs.length ? (yrs.length === 1 ? String(yrs[0]) : yrs[yrs.length - 1] + '–' + yrs[0]) : null;
      const draw = dy.length ? { year: dy[0], span: span(dy), seasons: dy.length, apps: S_(dy, 'a'), drew: S_(dy, 'd'),
        odds: S_(dy, 'a') ? Math.min(1, S_(dy, 'd') / S_(dy, 'a')) : null, resApps: S_(dy, 'ra') || null, resDrew: S_(dy, 'rd'), nrApps: S_(dy, 'na') || null, nrDrew: S_(dy, 'nd') } : null;
      const m = S_(hy, 'm'), tYrs = hy.filter((y) => h.hist[y].t != null), mt = d3.sum(tYrs, (y) => h.hist[y].m || 0);
      const p4y = hy.filter((y) => h.hist[y].p4 != null), mp = d3.sum(p4y, (y) => h.hist[y].m || 0);
      const last = hy.length ? { year: hy[0], span: span(hy), seasons: hy.length, hunters: S_(hy, 'h'), harvest: S_(hy, 'k'),
        success: S_(hy, 'h') ? S_(hy, 'k') / S_(hy, 'h') : null, trophy: mt ? d3.sum(tYrs, (y) => h.hist[y].t) / mt : null,
        ...(mp ? { bucks: mp, p4n: d3.sum(p4y, (y) => h.hist[y].p4), p5n: d3.sum(p4y, (y) => h.hist[y].p5 || 0) } : {}) } : null;
      if (last && last.bucks) { last.p4 = last.p4n / last.bucks; last.p5 = last.p5n / last.bucks; }
      if (REGS.agency === 'WDFW') {   // Washington's odds live with the season's harvest record (permits ÷ applications)
        out = { ...h, draw: null, last: last || draw ? { ...(last || {}), ...(draw ? { apps: draw.apps, permits: draw.drew, odds: draw.odds, oddsSpan: draw.span } : {}) } : h.last };
      } else {
        out = { ...h, draw: draw ? { ...(h.draw || {}), ...draw } : h.draw, last: last || h.last };
      }
    }
    winCache.set(key, out);
    return out;
  }
  const H_ = (k) => REGS.hunts[k] && huntWin(REGS.hunts[k]);
  const WSPAN = () => EP.win === '1' ? 'latest season\'s' : 'last ' + EP.win + ' seasons\'';
  const huntOdds = (h) => h.draw && h.draw.odds != null ? h.draw.odds : h.last && h.last.odds != null ? h.last.odds : null;
  const huntRows = () => Object.keys(REGS.hunts).map((k) => [k, H_(k)]).map(([k, h]) => {
    const sn = SNOW && SNOW.hunts ? SNOW.hunts[k] || null : null;
    const cr = creepOf(h, MY.res);
    const ly = likelyYear(cr, MY.pts, REGS.year + 1);
    const odds = huntOdds(h), succ = h.last && h.last.success != null ? h.last.success : null;
    return { h, num: h.num, name: h.name, units: h.units.join(', '), w: h.w, dates: h.dates, legal: h.legal || '', who: h.who || '',
      open: !h.who || /open to all/i.test(h.who), sex: sexOf(h.legal), permits: h.permits, odds,
      nr: h.draw && h.draw.nrApps ? Math.min(1, (h.draw.nrDrew || 0) / h.draw.nrApps) : null,
      apps: h.draw ? h.draw.apps : h.last ? h.last.apps : null, success: succ, combo: odds != null && succ != null ? odds * succ : null,
      start: (h.dates[0] || [''])[0], snow: sn ? sn.s : null, snowF: sn,
      drive: huntDrive(h),
      avgF: avgDrawn(h, MY.res), avgPts: (avgDrawn(h, MY.res) || {}).avg ?? null,
      cutF: cr, cut: cr ? cr.now : null, likely: ly == null ? null : ly === Infinity ? 9999 : ly,
      ...(() => {   // the hunt's units together: public share by area, and permits per square mile of public land
        const us = h.units.map((u) => unitInfo.get(u)).filter((u) => u && u.areaKm2);
        const a = d3.sum(us, (u) => u.areaKm2), pa = d3.sum(us, (u) => u.areaKm2 * (u.publicShare || 0));
        return { pub: a ? pa / a : null, press: pa > 1 && h.permits != null ? h.permits / (pa * 0.386102) : null };
      })(),
      mine: (() => { const o = oddsAt(h, MY.res, MY.pts); return o ? o.odds : null; })(), mineAt: oddsAt(h, MY.res, MY.pts),
      bucks: h.last && h.last.bucks != null ? h.last.bucks : null, p4: h.last ? h.last.p4 ?? null : null, p5: h.last ? h.last.p5 ?? null : null,
      p4n: h.last ? h.last.p4n || 0 : 0, p5n: h.last ? h.last.p5n || 0 : 0,
      p4s: h.last && h.last.p4 != null ? h.last.p4 + (h.last.p4n || 0) / 1e5 : null, p5s: h.last && h.last.p5 != null ? h.last.p5 + (h.last.p5n || 0) / 1e5 : null };
  });
  // Point classes of bucks taken, as WDFW's deer harvest reports count them (4+ = the 4 and 5+ classes).
  const ptCell = (share, n, bucks) => share == null ? '—' : el('span', {}, el('b', { text: pct(share) }), el('div', { class: 'ep-sub', text: comma(n) + ' of ' + comma(bucks) + ' bucks' }));
  function setMode(m, keep) { EP.mode = m; drawModeBar(); redraw(); if (m === 'g' && !keep) window.scrollTo({ top: 0 }); }
  function drawModeBar() {
    if (!REGS || !Object.keys(REGS.hunts || {}).length) { modeBar.replaceChildren(); return; }
    const s = el('span', { class: 'ep-seg ep-modeseg', role: 'group', 'aria-label': 'Hunt type' });
    [['g', 'General seasons' + (REGS.agency === 'WDFW' ? ' (OTC)' : '')], ['d', REGS.drawWord + 's (draw)']].forEach(([v, t]) => {
      const b = el('button', { type: 'button', class: EP.mode === v ? 'on' : null, 'aria-pressed': String(EP.mode === v), text: t });
      b.addEventListener('click', () => { if (EP.mode !== v) setMode(v); });
      s.append(b);
    });
    modeBar.replaceChildren(s);
  }
  function drawPermits() {
    drawModeBar();
    if (!REGS) { permBox.replaceChildren(el('p', { class: 'ep-loading', text: 'Loading draw hunts…' })); return; }
    const R = REGS, word = R.drawWord.toLowerCase() + 's';
    const all = huntRows();
    const PTS = all.some((r) => r.p4 != null);
    const BYPTS = all.some((r) => r.h.points);
    const ptsIn = el('input', { type: 'number', min: 0, max: 40, step: 1, class: 'dash-select ep-ptsin', value: MY.pts == null ? '' : MY.pts, placeholder: 'e.g. 3', 'aria-label': 'Your bonus points' });
    ptsIn.addEventListener('change', () => { const v = ptsIn.value === '' ? null : Math.max(0, Math.round(+ptsIn.value)); MY.pts = isNaN(v) ? null : v; saveMy(); if (MY.pts != null) { PF.sort = 'mine'; PF.dir = 'desc'; } drawPermits(); });
    // Hunt categories (Washington: points are kept separately for each category)
    const CATS = [...new Set(all.map((r) => r.h.category).filter(Boolean))].sort((x, y) => ((WA_CAT_ORDER.indexOf(x) + 99) % 99) - ((WA_CAT_ORDER.indexOf(y) + 99) % 99));
    const useCats = R.agency === 'WDFW' && CATS.length > 1;
    if (!useCats || !CATS.includes(PF.cat)) PF.cat = '';
    const catShort = (c) => WA_CAT_NAME[c] || c;
    const catKey = (c) => code + '|' + c;
    const catPts = (c) => { try { const v = JSON.parse(localStorage.getItem('bgp-points') || 'null'); return v && v.by && v.by[catKey(c)] != null ? v.by[catKey(c)] : null; } catch (e) { return null; } };
    const rows = all.filter((r) => drivePass(r.drive) && (!PF.cat || r.h.category === PF.cat) && (!PF.w || wFits(r.h, PF.w)) && (!PF.sex || r.sex === PF.sex || (PF.sex !== 'a' && r.sex === 'a')) && (!PF.open || r.open)
      && (!PF.pts || (PF.pts === '4' ? r.p4n > 0 : r.p5n > 0)) && (!PF.unit || r.h.units.includes(PF.unit)) && (!PF.q || (r.name + ' ' + r.num + ' ' + r.units).toLowerCase().includes(PF.q.toLowerCase())));
    // What matters to you: each pick ranks the hunts shown (0 to 1), and the match score is the average
    const DPRI = [
      { k: 'd', t: 'Easy draw', v: (r) => MY.pts != null && r.mine != null ? r.mine : MY.res === 'nr' && r.nr != null ? r.nr : r.odds },
      { k: 's', t: 'High success', v: (r) => r.h.last && r.h.last.hunters >= 10 ? r.success : null },
      { k: 't', t: 'Big ' + SP.males, v: (r) => r.p4 != null ? (r.bucks >= 10 ? r.p4 : null) : r.h.last && r.h.last.trophy != null ? r.h.last.trophy : null },
      { k: 'p', t: 'Public land', v: (r) => r.pub },
      { k: 'q', t: 'Few hunters per mile', v: (r) => r.press == null ? null : -r.press },
      { k: 'n', t: 'Soon at my points', v: (r) => r.likely == null ? null : -r.likely },
      { k: 'w', t: 'Little snow', v: (r) => r.snow == null ? null : -r.snow },
      { k: 'x', t: 'Deep snow (late hunts)', v: (r) => r.snow }
    ].filter((x) => all.some((r) => x.v(r) != null));
    const dDefault = DPRI.some((x) => x.k === 'n') ? 'ns' : 'ds';
    const dOn = () => { const p = DPRI.filter((x) => (PF.pri || dDefault).includes(x.k)); return p.length ? p : DPRI.filter((x) => 'ds'.includes(x.k)); };
    {
      const rank = (vals) => { const s = vals.filter((v) => v != null).sort((a, b) => a - b); return (v) => v == null || !s.length ? null : (d3.bisectLeft(s, v) + d3.bisectRight(s, v)) / 2 / s.length; };
      const on = dOn().map((x) => ({ x, f: rank(rows.map(x.v)) }));
      rows.forEach((r) => { const ps = on.map(({ x, f }) => f(x.v(r))).filter((v) => v != null); r.fit = ps.length && ps.length * 2 >= on.length ? d3.mean(ps) : null; });
    }
    const priBox = el('div', { class: 'ep-pri' }, el('span', { class: 'ep-pri-l', text: 'What matters to you (pick any):' }), ...DPRI.map((x) => {
      const onK = new Set(dOn().map((y) => y.k));
      const b = el('button', { type: 'button', class: onK.has(x.k) ? 'on' : null, 'aria-pressed': String(onK.has(x.k)), text: (onK.has(x.k) ? '✓ ' : '') + x.t });
      b.addEventListener('click', () => {
        const n = new Set(onK);
        if (n.has(x.k)) { if (n.size > 1) n.delete(x.k); } else { n.add(x.k); if (x.k === 'w') n.delete('x'); if (x.k === 'x') n.delete('w'); }
        PF.pri = DPRI.filter((y) => n.has(y.k)).map((y) => y.k).join('');
        PF.sort = 'fit'; PF.dir = 'desc';
        drawPermits();
      });
      return b;
    }));
    sortRows(rows, PF.sort, PF.dir);
    if (PF.sort === 'fit') {   // hunts with no score (too little data) go last
      const a = rows.filter((r) => r.fit != null), b = rows.filter((r) => r.fit == null);
      rows.splice(0, rows.length, ...a, ...b);
    }
    const wOpts = [['', 'All'], ...['archery', 'muzzleloader', 'modern', 'rifle'].filter((w) => all.some((r) => r.w === w)).map((w) => [w, WLABEL[w]])];
    if (PF.w === 'x') PF.w = '';
    const seg2 = (opts, cur, set, aria) => {
      const s = el('span', { class: 'ep-seg', role: 'group', 'aria-label': aria });
      opts.forEach(([v, t]) => { const b = el('button', { type: 'button', class: v === cur ? 'on' : null, 'aria-pressed': String(v === cur), text: t }); b.addEventListener('click', () => { set(v); drawPermits(); }); s.append(b); });
      return s;
    };
    const unitSel = el('select', { class: 'dash-select', 'aria-label': cap(U) }, el('option', { value: '', text: 'All ' + Us }),
      ...S.units.filter((u) => all.some((r) => r.h.units.includes(u.unit))).map((u) => el('option', { value: u.unit, text: uname(u.unit) })));
    unitSel.value = PF.unit;
    unitSel.addEventListener('change', () => { PF.unit = unitSel.value; drawPermits(); });
    const q = el('input', { type: 'search', class: 'dash-select', placeholder: 'Hunt name or number', value: PF.q, 'aria-label': 'Search hunts' });
    q.addEventListener('change', () => { PF.q = q.value.trim(); drawPermits(); });
    const openCb = el('input', { type: 'checkbox', checked: PF.open });
    openCb.addEventListener('change', () => { PF.open = openCb.checked; drawPermits(); });
    const controls = el('div', { class: 'ep-controls' },
      ctl('Weapon', seg2(wOpts, PF.w, (v) => { PF.w = v; }, 'Weapon')),
      ctl('Averaging window', seg2([['1', 'Latest'], ['5', '5 years'], ['10', '10 years'], ['20', '20 years']], EP.win, (v) => { EP.win = v; saveHash(); }, 'Averaging window')),
      ctl(cap(SP.male) + ' or ' + SP.females.replace(/s$/, ''), seg2([['', 'Any'], ['m', cap(SP.males)], ['f', cap(SP.females)]], PF.sex, (v) => { PF.sex = v; }, 'Legal animal')),
      BYPTS ? ctl('You apply as', seg2([['res', 'Resident'], ['nr', 'Nonresident']], MY.res, (v) => { MY.res = v; saveMy(); }, 'Residency')) : null,
      BYPTS ? ctl('Your ' + (R.pointsWord || 'points'), ptsIn) : null,
      useCats ? ctl('Hunt category (points are kept per category)', (() => {
        const sel = el('select', { class: 'dash-select', 'aria-label': 'Hunt category' }, el('option', { value: '', text: 'All categories' }),
          ...CATS.map((c) => el('option', { value: c, text: catShort(c) + ' (' + all.filter((r) => r.h.category === c).length + ')' })));
        sel.value = PF.cat;
        sel.addEventListener('change', () => { PF.cat = sel.value; drawPermits(); });
        return sel;
      })()) : null,
      useCats && PF.cat ? ctl('Your ' + catShort(PF.cat) + ' points', (() => {
        const i = el('input', { type: 'number', min: 0, max: 40, step: 1, class: 'dash-select ep-ptsin', value: catPts(PF.cat) ?? '', placeholder: '0', 'aria-label': 'Your ' + catShort(PF.cat) + ' points' });
        i.addEventListener('change', () => {
          try {
            const v = JSON.parse(localStorage.getItem('bgp-points') || 'null') || {}; v.by = v.by || {};
            const n = i.value === '' ? null : Math.max(0, Math.round(+i.value));
            if (n == null || isNaN(n)) delete v.by[catKey(PF.cat)]; else v.by[catKey(PF.cat)] = n;
            localStorage.setItem('bgp-points', JSON.stringify(v));
          } catch (e) { /* storage may be off */ }
        });
        return el('span', {}, i, el('span', { class: 'ep-sub', text: ' Saved for your plan. WDFW weights the draw by points, but doesn\'t publish odds by points, so the odds here are for all applicants.' }));
      })()) : null,
      PTS ? ctl('Bucks taken, ' + WSPAN() + ' harvest reports', seg2([['', 'Any'], ['4', '4+ pt'], ['5', '5+ pt']], PF.pts, (v) => { PF.pts = v; }, 'Point class of bucks taken')) : null,
      ctl(cap(U), unitSel), ctl('Search', q), ctl('Drive time from your ZIP', driveCtl(() => drawPermits())),
      el('label', { class: 'ep-check' }, openCb, ' Open to all hunters only (hide master hunter, youth, senior, disabled and other restricted hunts)'), priBox);
    // map: each unit shaded by the best draw odds among the hunts shown
    const best = new Map();
    // your odds: at your points if you've entered them, else for your residency
    const myOdds = (r) => MY.pts != null && r.mine != null ? r.mine : MY.res === 'nr' && r.nr != null ? r.nr : r.odds;
    const oddsWho = MY.pts != null ? 'at your ' + MY.pts + ' pts' : MY.res === 'nr' ? 'nonresident' : 'all applicants';
    rows.forEach((r) => r.h.units.forEach((u) => {
      const o = myOdds(r), b = best.get(u);
      if (!b) best.set(u, { odds: o, r, n: 1, permits: r.permits || 0, all: [r] });
      else { b.n += 1; b.permits += r.permits || 0; b.all.push(r); if ((o ?? -1) > (b.odds ?? -1)) { b.odds = o; b.r = r; } }
    }));
    const mapBox2 = el('div', { class: 'ep-map' });
    const tableBody = el('tbody');
    const cols = [
      { f: 'num', t: 'Hunt', l: 1, v: (r) => {
        // the unit(s) right by the hunt number, so it reads at a glance on a phone (e.g. "1205 · GMU 204")
        const us = r.h.units || [], uw = us.length > 1 ? cap(Us) : cap(U);
        const ut = us.length ? uw + ' ' + (us.length > 3 ? us.slice(0, 3).join(', ') + ' +' + (us.length - 3) : us.join(', ')) : '';
        return el('div', {}, el('span', { class: 'nowrap' }, starBtn(huntItem(r.h), true), el('a', { href: huntHref(r.h), title: 'Everything on hunt ' + r.num, text: r.num })),
          ut ? el('div', { class: 'ep-sub ep-hunit', text: ut }) : null);
      } },
      { f: 'fit', t: 'Match', v: (r) => r.fit == null ? '—' : el('b', { title: 'How this hunt ranks on what you picked (' + dOn().map((x) => x.t.toLowerCase()).join(', ') + '), among the hunts shown: 100 is the best.', text: Math.round(r.fit * 100) + '/100' }) },
      { f: 'name', t: 'Name', l: 1, v: (r) => el('span', {}, el('b', { text: r.name }), r.h.category ? el('div', { class: 'ep-sub', text: r.h.category }) : null) },
      { f: 'pub', t: 'Public land', v: (r) => r.pub == null ? '—' : pct(r.pub) },
      DRIVE.ll && { f: 'drive', asc: true, t: 'Drive from ' + DRIVE.zip + ' (est.)', v: (r) => hrsTxt(r.drive) },
      { f: 'units', t: cap(Us), l: 1, v: (r) => r.h.units.length > 6 ? r.h.units.slice(0, 6).join(', ') + ' +' + (r.h.units.length - 6) : r.units },
      { f: 'w', t: 'Weapon', l: 1, v: (r) => WLABEL[r.w] || r.h.method || '' },
      { f: 'start', t: 'Dates', l: 1, v: (r) => ranges(r.dates) },
      SNOW && Object.keys(SNOW.hunts || {}).length && { f: 'snow', t: '6+ in snow', v: (r) => r.snowF ? el('span', { title: 'Share of the hunt\'s ' + Us + ' with 6+ inches of snow during its dates in a typical year (' + r.snowF.sl + '% in a low-snow year, ' + r.snowF.sh + '% in a big-snow year). Average depth ' + r.snowF.d + ' in.' + (r.snowF.hs != null ? ' Upper third by elevation: ' + r.snowF.hs + '% (' + r.snowF.hsh + '% in a big-snow year).' : '') + (r.snowF.part ? ' Only the days from September through December are counted.' : ''), text: r.snowF.s + '%' + (r.snowF.part ? '*' : '') }) : '—' },
      { f: 'legal', t: 'Legal ' + SP.plural, l: 1, v: (r) => r.legal + (r.open ? '' : ' · ' + r.who) },
      { f: 'permits', t: 'Permits ' + R.year, v: (r) => r.permits != null ? comma(r.permits) : '—' },
      { f: 'apps', t: 'Applied' + (EP.win === '1' ? ' (latest)' : ', ' + EP.win + '-yr total'), v: (r) => r.apps != null ? comma(r.apps) : '—' },
      { f: 'odds', t: 'Draw odds', v: (r) => el('b', { text: oneIn(r.odds) }) },
      BYPTS && MY.pts != null && { f: 'mine', t: 'Your odds (' + (MY.res === 'res' ? 'resident' : 'nonresident') + ', ' + MY.pts + ' pts)', v: (r) => r.mineAt ? el('span', {}, el('b', { text: oneIn(r.mine) }), el('div', { class: 'ep-sub', text: (r.mineAt.exact ? '' : 'at ' + r.mineAt.at + ' pts: ') + comma(r.mineAt.drew) + ' of ' + comma(r.mineAt.apps) })) : '—' },
      all.some((r) => r.nr != null) && { f: 'nr', t: 'Nonresident odds', v: (r) => oneIn(r.nr) },
      all.some((r) => r.avgF) && { f: 'avgPts', asc: true, t: 'Avg points of those who drew (' + (MY.res === 'res' ? 'resident' : 'nonresident') + ', ' + R.year + ')', v: (r) => r.avgF ? el('span', { title: comma(r.avgF.n) + ' ' + (MY.res === 'res' ? 'residents' : 'nonresidents') + ' drew, holding ' + d3.format('.1~f')(r.avgF.min) + ' to ' + d3.format('.1~f')(r.avgF.max) + ' points.' + (R.agency === 'WGFD' || R.agency === 'ODFW' ? ' Includes the estimated random-draw winners, who can hold few points.' : ''), text: d3.format('.1f')(r.avgF.avg) }) : '—' },
      all.some((r) => r.cutF) && { f: 'cut', asc: true, t: 'Points needed (' + (MY.res === 'res' ? 'resident' : 'nonresident') + ', ' + R.year + ')', v: (r) => r.cutF ? el('span', { title: cutTip(r.cutF), text: d3.format('.1~f')(r.cutF.now) + trendTxt(r.cutF) }) : '—' },
      all.some((r) => r.cutF) && MY.pts != null && { f: 'likely', asc: true, t: 'Your likely draw (' + MY.pts + ' pts)', v: (r) => r.likely == null ? '—' : r.likely === 9999 ? el('span', { class: 'ep-sub', title: 'Points needed are climbing at least as fast as you earn them.', text: 'Not at this pace' }) : el('b', { text: r.likely === R.year + 1 ? 'Next draw (' + r.likely + ')' : String(r.likely) }) },
      { f: 'success', t: 'Success' + (EP.win === '1' ? ' (latest)' : ', ' + EP.win + '-yr'), v: (r) => r.success != null ? pct(r.success) : '—' },
      PTS && { f: 'p4s', t: '4+ pt bucks', v: (r) => ptCell(r.p4, r.p4n, r.bucks) },
      PTS && { f: 'p5s', t: '5+ pt bucks', v: (r) => ptCell(r.p5, r.p5n, r.bucks) },
      { f: 'combo', t: 'Odds × success', v: (r) => r.combo != null ? (r.combo >= 0.001 ? pct(r.combo, '.1%') : '<0.1%') : '—' }
    ].filter(Boolean);
    const headRow = el('tr', {}, ...cols.map((c) => {
      const on = PF.sort === c.f;
      const th = el('th', { class: [c.l ? 'l' : '', on ? 'ep-' + PF.dir : ''].join(' ').trim() || null, tabindex: 0, 'aria-sort': on ? (PF.dir === 'asc' ? 'ascending' : 'descending') : 'none', text: c.t });
      const go = () => { PF.dir = PF.sort === c.f ? (PF.dir === 'asc' ? 'desc' : 'asc') : (c.l || c.asc ? 'asc' : 'desc'); PF.sort = c.f; drawPermits(); };
      th.addEventListener('click', go); th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      return th;
    }));
    rows.slice(0, 400).forEach((r) => {
      const tr = el('tr', {}, ...cols.map((c) => { const v = c.v(r); return el('td', { class: c.l ? 'l' : null }, typeof v === 'string' ? document.createTextNode(v) : v); }));
      tableBody.append(tr);
    });
    const withOdds = rows.filter((r) => r.odds != null);
    const top = withOdds.slice().sort((a, b) => (b.combo ?? -1) - (a.combo ?? -1))[0];
    permBox.replaceChildren(
      controls,
      el('p', { class: 'ep-note' }, 'Tap ☆ Add next to a hunt to put it on your shortlist. ', el('a', { href: '/plan/', text: 'Your plan' }), ' uses those hunts to work out when you\'ll likely draw and what each year costs.'),
      el('p', { class: 'ep-note', text: EP.win === '1' ? 'Showing each hunt\'s latest season. Pick 5, 10 or 20 years above to average odds, success and buck sizes over more seasons.' : 'Odds, success and buck sizes are pooled over each hunt\'s last ' + EP.win + ' seasons on record (all applicants ÷ all permits, all kills ÷ all hunters), so one odd year counts for less. Hunts with fewer seasons on record use what there is. Odds by points use the latest draw.' }),
      el('p', { class: 'ep-note', text: R.agency === 'WDFW'
        ? 'Washington\'s special permits are drawn each spring, and you apply by hunt number. Draw odds here are permits ÷ applications for the same hunt, so they show how crowded a hunt is, not your own chance: the draw is weighted by your points. Success is the share of permit holders who reported a kill. Odds × success is a rough chance of drawing and then filling the tag.' + (PTS ? ' 4+ pt and 5+ pt bucks are shares of the bucks permit holders reported taking in ' + (R.year - 1) + ', in WDFW\'s harvest-report point classes (1, 2, 3, 4 and 5+ points; 4+ counts the 4 and 5+ classes). Many hunts took only a few bucks, so one buck swings these a lot.' : '')
        : R.agency === 'FWP' ? 'Montana\'s deer and elk permits are drawn in April and B licenses in June; you apply by permit number. Draw odds are the share of applicants who drew in FWP\'s ' + R.year + ' drawing. Enter your bonus points to see the share who drew at your level (where no one applied with exactly your points, the nearest lower level is used). B licenses are antlerless. Permit seasons and legal animals vary: check FWP\'s regulations.'
        : R.agency === 'WGFD' ? 'Wyoming\'s limited quota licenses are drawn by hunt area and license type (Area 7 Type 1, say); Region licenses are the nonresident general licenses. Nonresident elk is drawn in May, deer and the resident draws in June. Draw odds are the share of first-choice applicants who drew in WGFD\'s ' + R.year + ' draw (older years for licenses that weren\'t offered in it). Enter your nonresident preference points to see estimated odds at your level: 75% of licenses go by points and 25% at random, which is spread evenly here. Special (higher fee) licenses have their own odds, noted under each hunt. Success is from WGFD\'s ' + (R.harvestYear || R.year) + ' harvest survey. Odds × success is a rough chance of drawing and then filling the license.'
        : R.agency === 'ODFW' ? 'Oregon\'s controlled hunts are drawn in June (apply by May 15), and you apply by hunt number. Draw odds are the share of first-choice applicants who drew in ODFW\'s ' + R.year + ' draw (older years for hunts that weren\'t offered in it). Enter your preference points to see estimated odds at your level: ODFW gives 75% of tags to the applicants with the most points and the other 25% by random draw, which is spread evenly here. Success is from ' + (R.harvestYear || R.year) + ' mandatory harvest reports. Odds × success is a rough chance of drawing and then filling the tag.' + (SP.key === 'deer' ? ' From 2026, Eastern Oregon buck hunts use new Deer Hunt Areas, so check ODFW\'s current hunt numbers before you apply.' : '')
        : 'Idaho\'s controlled hunts take applications May 1 to June 5, with results in early July; you apply by hunt number. Draw odds are the share of first-choice applicants who drew in the ' + R.year + ' draw (nonresidents shown separately). Success is from the ' + (R.year - 1) + ' season. Odds × success is a rough chance of drawing and then filling the tag.' }),
      el('div', { class: 'ep-kpis' },
        el('div', { class: 'ep-card' }, el('p', { class: 'ep-kl', text: cap(word) + ' shown' }), el('div', { class: 'ep-big', text: comma(rows.length) }), el('div', { class: 'ep-sub', text: comma(d3.sum(rows, (r) => r.permits || 0)) + ' permits in ' + R.year })),
        el('div', { class: 'ep-card' }, el('p', { class: 'ep-kl', text: 'Best odds × success' }), el('div', { class: 'ep-big', text: top ? pct(top.combo, '.1%') : '—' }), el('div', { class: 'ep-sub', text: top ? 'Hunt ' + top.num + ' ' + top.name + ': ' + oneIn(top.odds) + ' odds, ' + pct(top.success) + ' success' : 'No draw results for these hunts' })),
        el('div', { class: 'ep-card' }, el('p', { class: 'ep-kl', text: 'Applications' }), el('div', { class: 'ep-big', text: comma(d3.sum(rows, (r) => r.apps || 0)) }), el('div', { class: 'ep-sub', text: R.agency === 'WDFW' ? 'For these hunts in ' + (R.year - 1) : 'First-choice, ' + R.year + ' draw' }))),
      el('section', { class: 'ep-card' }, el('h2', { text: 'Map: best draw odds in each ' + lu }), el('p', { class: 'ep-cap', text: 'Each ' + lu + ' is shaded by the best draw odds among the hunts shown that cover it (' + oddsWho + '): ' + SHADE + ' is easier to draw. ' + (SHADE === 'lighter' ? 'Unshaded' : 'Gray') + ' ' + Us + ' have none of these hunts. Point at a ' + lu + ' for its hunts; tap it to list only those.' }), mapBox2),
      el('section', { class: 'ep-card' }, el('div', { class: 'ep-tablehead' }, el('h2', { text: cap(word) })),
        el('p', { class: 'ep-cap', text: comma(rows.length) + ' hunts' + (rows.length > 400 ? ' (first 400 shown; narrow the filters to see the rest)' : '') + '. Tap a heading to sort. Tap a hunt number for everything on that hunt.' }),
        el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable ep-freeze', 'aria-label': cap(word) }, el('thead', {}, headRow), tableBody))));
    // draw the map
    const W = Math.max(280, mapBox2.clientWidth || permBox.clientWidth - 40);
    const [[x0, y0], [x1, y1]] = d3.geoBounds(S.geo);
    const proj = d3.geoConicConformal().parallels([y0 + (y1 - y0) / 6, y1 - (y1 - y0) / 6]).rotate([-(x0 + x1) / 2, 0]);
    proj.fitWidth(W - 12, S.geo);
    let mh = d3.geoPath(proj).bounds(S.geo)[1][1];
    if (mh > 820) { proj.fitExtent([[6, 6], [W - 6, 826]], S.geo); mh = 826; }
    const H = Math.ceil(mh) + 40, path = d3.geoPath(proj);
    const css = getComputedStyle(document.documentElement);
    const stops = [1, 2, 3, 4, 5].map((i, n) => css.getPropertyValue('--map-' + i).trim() || ['#EEF3E0', '#BCD8A4', '#6FA77E', '#2C6B52', '#0F3A2C'][n]);
    const vals = [...best.values()].map((b) => b.odds).filter((v) => v != null);
    const max = Math.min(1, d3.quantile(vals.sort(d3.ascending), 0.95) || 1) || 1;
    const color = d3.scaleSequential(d3.interpolateRgbBasis(stops)).domain([0, max]).clamp(true);
    const svg = d3.select(mapBox2).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', 'Map of ' + Us + ' shaded by best draw odds');
    const tip = d3.select(mapBox2).append('div').attr('class', 'ep-tip').style('display', 'none');
    svg.append('g').selectAll('path').data(S.geo.features).join('path').attr('d', path)
      .style('fill', (f) => { const b = best.get(f.properties.unit); return !b ? 'var(--map-empty)' : b.odds == null ? '#d9d4c7' : color(b.odds); })
      .style('stroke', (f) => f.properties.unit === PF.unit ? 'var(--color-fg)' : 'var(--color-panel)').style('stroke-width', (f) => f.properties.unit === PF.unit ? 2.5 : 0.8)
      .style('cursor', (f) => best.has(f.properties.unit) ? 'pointer' : 'default')
      .on('pointerenter pointermove', (ev, f) => {
        const u = f.properties.unit, b = best.get(u);
        tip.style('display', null).html('');
        tip.append('div').append('b').text(uname(u));
        if (!b) tip.append('div').text('No ' + word + ' match your filters');
        else {
          tip.append('div').attr('class', 'ep-tipodds').text('Best odds: ' + oneIn(b.odds) + ' (' + oddsWho + ')');
          const top = b.all.slice().sort((x, y) => (myOdds(y) ?? -1) - (myOdds(x) ?? -1));
          top.slice(0, 5).forEach((r) => tip.append('div').text(oneIn(myOdds(r)) + ' · ' + r.num + ' ' + (r.name || '') + (r.w ? ' · ' + (WLABEL[r.w] || r.w).toLowerCase() : '')));
          if (top.length > 5) tip.append('div').text('+ ' + (top.length - 5) + ' more');
          tip.append('div').attr('class', 'ep-sub').text(b.n + ' hunt' + (b.n === 1 ? '' : 's') + ', ' + comma(b.permits) + ' permits');
          tip.append('div').attr('class', 'ep-tiphint').text('Tap to list only this ' + lu + '\'s hunts');
        }
        tipAt(tip, ev, mapBox2, 80);
      })
      .on('pointerleave', () => tip.style('display', 'none'))
      .on('click', (ev, f) => { if (best.has(f.properties.unit)) { PF.unit = PF.unit === f.properties.unit ? '' : f.properties.unit; drawPermits(); } });
    if (S.split) svg.append('path').datum(S.split).attr('d', path).style('fill', 'none').style('stroke', 'var(--color-fg)').style('stroke-width', 1.4).style('stroke-opacity', 0.55).style('pointer-events', 'none');
    if (W >= 420) svg.append('g').selectAll('text').data(S.geo.features.filter((f) => path.area(f) > (W >= 700 ? 120 : 220))).join('text')
      .attr('transform', (f) => { const c = path.centroid(f); return isNaN(c[0]) ? 'translate(-99,-99)' : `translate(${c[0]},${c[1]})`; })
      .attr('text-anchor', 'middle').attr('dy', '0.35em').style('font-size', W >= 700 ? '10px' : '8px').style('pointer-events', 'none')
      .style('fill', (f) => { const b = best.get(f.properties.unit); return b && b.odds != null && d3.lab(color(b.odds)).l < 55 ? '#fff' : 'var(--color-fg)'; })
      .text((f) => f.properties.unit);
    const lw = Math.min(260, W - 40), ly = H - 26;
    const gid = 'ep-dgrad-' + code, grad = svg.append('defs').append('linearGradient').attr('id', gid);
    d3.range(0, 1.01, 0.1).forEach((t) => grad.append('stop').attr('offset', t * 100 + '%').attr('stop-color', color(t * max)));
    svg.append('rect').attr('x', 10).attr('y', ly).attr('width', lw).attr('height', 10).attr('rx', 2).style('fill', `url(#${gid})`);
    svg.append('text').attr('x', 10).attr('y', ly + 23).text('Harder to draw');
    svg.append('text').attr('x', 10 + lw).attr('y', ly + 23).attr('text-anchor', 'end').text(pct(max) + '+ odds');
  }
  // ---------- Hunt page: everything for one draw hunt, opened from its hunt number ----------
  const H = {};
  const huntNum = () => { try { return new URLSearchParams(location.hash.slice(1)).get('n') || ''; } catch (e) { return ''; } };
  function buildHuntPage() {
    H.title = el('h1', { text: 'Hunt ' + huntNum() });
    H.sub = el('p', { class: 'ep-take' });
    H.crumb = el('span');
    root.replaceChildren(
      el('header', { class: 'band' }, el('p', { class: 'ep-crumb' }, el('a', { href: '/', text: 'Big Game Planner' }), ' / ', el('a', { href: '/#species=' + SP.key, text: C.name }), ' / ',
        el('a', { href: '../#h=d', text: SPNAME }), H.crumb, slLink()), H.title, H.star = el('div', { class: 'ep-starrow' }), H.sub),
      el('div', { class: 'ep-controls' }, el('label', {}, el('span', { class: 'ep-lbl', text: 'You apply as' }), H.res = el('span', { class: 'ep-seg', role: 'group', 'aria-label': 'You apply as' }))),
      H.kpis = el('div', { class: 'ep-kpis' }),
      H.body = el('div', { class: 'ep-huntbody' }, el('p', { class: 'ep-loading', text: 'Loading the hunt…' })));
    if (FEESP) root.append(el('section', { class: 'ep-card ep-costcard' }, el('h2', { text: 'What it costs' }), costCap, costBox));
    root.append(el('p', { class: 'ep-foot', text: 'Data built ' + S.built + '. ' + C.foot }));
    window.addEventListener('hashchange', () => safe(drawHunt));
    loadRegs().then(() => safe(drawHunt));
  }
  function drawHunt() {
    if (!REGS) return;
    const num = huntNum();
    const key = Object.keys(REGS.hunts).find((k) => String(REGS.hunts[k].num) === num) || (REGS.hunts[num] ? num : null);
    if (!key) {
      H.title.textContent = 'Hunt ' + num;
      H.body.replaceChildren(el('section', { class: 'ep-card' }, el('h2', { text: 'Hunt not found' }),
        el('p', {}, 'Hunt ' + num + ' isn\'t in ' + C.name + '\'s ' + REGS.year + ' list. ', el('a', { href: '../#h=d', text: 'See all ' + C.name + ' ' + SP.plural + ' draw hunts' }))));
      return;
    }
    const h = REGS.hunts[key], d = h.draw, l = h.last;
    const who = MY.res === 'nr' ? 'nr' : 'res', whoTxt = who === 'nr' ? 'nonresidents' : 'residents';
    if (C.residency) EP.res = who === 'nr' ? 'nr' : 'r';   // the cost card follows it
    // only worth asking where the odds differ by residency
    H.res.closest('.ep-controls').hidden = !((d && d.nrApps) || (h.points && h.points.nr && h.points.nr.length) || C.residency);
    H.res.replaceChildren(...[['res', 'Resident'], ['nr', 'Nonresident']].map(([v, tx]) => {
      const b = el('button', { type: 'button', class: v === who ? 'on' : null, 'aria-pressed': String(v === who), text: tx });
      b.addEventListener('click', () => { MY.res = v; saveMy(); drawHunt(); });
      return b;
    }));
    document.title = 'Hunt ' + h.num + ' ' + (h.name || '') + ' | ' + C.title + ' | Big Game Planner';
    H.title.textContent = 'Hunt ' + h.num + (h.name ? ' · ' + h.name : '');
    H.crumb.textContent = ' / Hunt ' + h.num;
    const dt = ranges(h.dates || []);
    H.sub.textContent = [h.category && h.category !== h.legal ? h.category : '', WLABEL[h.w] || h.method, dt, h.legal, h.permits != null ? comma(h.permits) + ' permits in ' + REGS.year : ''].filter(Boolean).join(' · ');
    H.star.replaceChildren(...[starBtn(huntItem(h)), h.url ? el('a', { class: 'ep-sllink', href: h.url, target: '_blank', rel: 'noopener', text: REGS.agency + '\'s page for this hunt ↗' }) : null].filter(Boolean));

    // ----- KPIs
    const odds = d ? d.odds : l ? l.odds : null;
    const resO = d && d.resApps ? Math.min(1, (d.resDrew || 0) / d.resApps) : null, nrO = d && d.nrApps ? Math.min(1, (d.nrDrew || 0) / d.nrApps) : null;
    const mine = oddsAt(h, who, MY.pts);
    const kpi = (t, v, s) => el('div', { class: 'ep-card' }, el('p', { class: 'ep-kl', text: t }), el('div', { class: 'ep-big', text: v }), el('div', { class: 'ep-sub', text: s || '' }));
    const dy = d ? d.year : l ? l.year : null;
    H.kpis.replaceChildren(...[
      kpi('Draw odds' + (dy ? ', ' + dy : ''), oneIn(mine && mine.odds != null ? mine.odds : who === 'nr' && nrO != null ? nrO : resO != null ? resO : odds),
        mine && mine.odds != null ? 'At your ' + MY.pts + ' points (' + whoTxt + ')' : resO != null || nrO != null ? 'Residents ' + oneIn(resO) + ' · nonresidents ' + oneIn(nrO) : 'Permits ÷ applications'),
      kpi('Applications', d ? comma(d.apps) : l && l.apps ? comma(l.apps) : '—', d ? comma(d.drew) + ' drew' : l && l.permits ? comma(l.permits) + ' permits' : ''),
      kpi('Success' + (l && l.year ? ', ' + l.year : ''), l && l.success != null ? pct(l.success) : '—', l && l.hunters ? comma(l.harvest) + ' of ' + comma(l.hunters) + ' hunters' : 'Not reported'),
      l && l.p4 != null ? kpi('4+ pt bucks', pct(l.p4), comma(l.p4n) + ' of ' + comma(l.bucks) + ' bucks') : null,
    ].filter(Boolean));

    const cards = [];
    // ----- Map of the hunt's units
    const mapBox = el('div', { class: 'ep-map ep-huntmap' });
    cards.push(el('section', { class: 'ep-card' }, el('h2', { text: 'Where it is' }),
      el('p', { class: 'ep-cap', text: (h.units.length === 1 ? 'The ' + lu : 'The ' + h.units.length + ' ' + Us) + ' this hunt covers, in orange. Tap one to open it.' + (h.where ? ' Area: ' + h.where : '') }), mapBox));
    H.drawMap = () => drawHuntMap(mapBox, h);

    // ----- Points
    const pr = h.points || {};
    const ptsTab = (k) => {
      const rows = (pr[k] || []).filter((r) => r[1] > 0);
      if (!rows.length) return null;
      const cr = creepOf(h, k), av = avgDrawn(h, k), ly = cr && MY.pts != null && k === who ? likelyYear(cr, MY.pts, REGS.year + 1) : null;
      return el('div', {}, el('h3', { text: k === 'nr' ? 'Nonresidents' : 'Residents' }),
        el('p', { class: 'ep-cap', text: [cr ? 'Points needed to draw by points in ' + cr.year + ': ' + d3.format('.1~f')(cr.now) + trendTxt(cr) : '', av ? 'Average points of those who drew: ' + d3.format('.1f')(av.avg) : '',
          ly ? (ly === Infinity ? 'At your points, not at this pace.' : 'At your ' + MY.pts + ' points, likely ' + ly + '.') : ''].filter(Boolean).join('. ') }),
        el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' }, el('thead', {}, el('tr', {}, ...['Points', 'Applicants', 'Drew', 'Odds'].map((t, i) => el('th', { class: i ? null : 'l', text: t })))),
          el('tbody', {}, ...rows.slice().reverse().map((r) => el('tr', { class: MY.pts != null && k === who && r[0] === MY.pts ? 'ep-on' : null },
            el('td', { class: 'l', text: String(r[0]) }), el('td', { text: comma(r[1]) }), el('td', { text: comma(r[2]) }), el('td', { text: oneIn(r[1] ? r[2] / r[1] : null) })))))));
    };
    const pts = [ptsTab('res'), ptsTab('nr')].filter(Boolean);
    if (pts.length) cards.push(el('section', { class: 'ep-card' }, el('h2', { text: 'Draw by points, ' + (d ? d.year : '') }),
      el('p', { class: 'ep-cap', text: 'Applicants and winners at each point level in the latest draw. Your row is highlighted when you\'ve entered your points on the planner.' }), el('div', { class: 'ep-ptsgrid' }, ...pts)));

    // ----- Year by year
    const yrs = Object.entries(h.hist || {}).sort((a, b) => b[0] - a[0]);
    if (yrs.length) {
      const has = (f) => yrs.some(([, v]) => v[f] != null);
      const cols = [['Year', (y) => y], has('a') && ['Applications', (y, v) => v.a != null ? comma(v.a) : '—'], has('d') && ['Drawn', (y, v) => v.d != null ? comma(v.d) : '—'],
        has('a') && ['Odds', (y, v) => v.a ? oneIn(Math.min(1, v.d / v.a)) : '—'], has('ra') && ['Res odds', (y, v) => v.ra ? oneIn(Math.min(1, v.rd / v.ra)) : '—'],
        has('na') && ['NR odds', (y, v) => v.na ? oneIn(Math.min(1, v.nd / v.na)) : '—'], has('h') && ['Hunters', (y, v) => v.h != null ? comma(v.h) : '—'],
        has('k') && ['Harvest', (y, v) => v.k != null ? comma(v.k) : '—'], has('h') && ['Success', (y, v) => v.h ? pct(v.k / v.h) : '—'],
        has('p4') && ['4+ pt', (y, v) => v.m ? pct(v.p4 / v.m) : '—']].filter(Boolean);
      cards.push(el('section', { class: 'ep-card' }, el('h2', { text: 'Year by year' }),
        el('p', { class: 'ep-cap', text: 'Every season on record for this hunt number. Odds are drawn ÷ applications; success is the share of permit holders who reported a kill.' }),
        el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable ep-freeze' }, el('thead', {}, el('tr', {}, ...cols.map(([t], i) => el('th', { class: i ? null : 'l', text: t })))),
          el('tbody', {}, ...yrs.map(([y, v]) => el('tr', {}, ...cols.map(([, f], i) => el('td', { class: i ? null : 'l', text: f(y, v) })))))))));
    }

    // ----- Snow during the hunt
    const sn = SNOW && SNOW.hunts ? SNOW.hunts[key] : null;
    if (sn) cards.push(el('section', { class: 'ep-card' }, el('h2', { text: 'Snow during the hunt' }),
      el('p', {}, 'In a typical year, ' + sn.s + '% of the hunt\'s ' + Us + ' have 6+ inches of snow during its dates (' + sn.sl + '% in a low-snow year, ' + sn.sh + '% in a big-snow year). Average depth ' + sn.d + ' in.'
        + (sn.hs != null ? ' In the upper third by elevation: ' + sn.hs + '% (' + sn.hsh + '% in a big-snow year).' : '')),
      el('p', { class: 'ep-cap', text: 'From NOAA\'s SNODAS daily snow grids' + (Array.isArray(SNOW.years) ? ', ' + SNOW.years.join('–') : '') + '.' })));

    // ----- Units it covers
    cards.push(el('section', { class: 'ep-card' }, el('h2', { text: cap(h.units.length === 1 ? U : Us) + ' it covers' }),
      el('p', { class: 'ep-cap', text: 'General-season figures for each ' + U + ' (' + (MNAME[EP.method] || '').toLowerCase() + ', last 5 seasons) give a feel for the ground; this hunt\'s own numbers are above.' }),
      el('div', { class: 'ep-tablewrap' }, el('table', { class: 'ep-rtable' }, el('thead', {}, el('tr', {}, ...[cap(U), 'Public land', 'General success', 'Hunters/yr'].map((t, i) => el('th', { class: i ? null : 'l', text: t })))),
        el('tbody', {}, ...h.units.map((u) => {
          const info = unitInfo.get(u) || {};
          const r = unitStats.find((x) => x.unit === u && x.win === '5' && x.method === EP.method) || unitStats.find((x) => x.unit === u && x.win === '5');
          return el('tr', {}, el('td', { class: 'l' }, el('a', { href: '../unit/#u=' + encodeURIComponent(u), text: uname(u) })),
            el('td', { text: info.publicShare != null ? pct(info.publicShare) : '—' }), el('td', { text: r && r.success != null ? pct(r.success) : '—' }), el('td', { text: r && r.hunters != null ? comma(Math.round(r.hunters)) : '—' }));
        }))))));

    // ----- Rules and notes
    const notes = [h.who ? 'Who can apply: ' + h.who : '', ...(h.notes || [])].filter(Boolean);
    if (notes.length) cards.push(el('section', { class: 'ep-card' }, el('h2', { text: 'Rules and notes' }), el('ul', {}, ...notes.map((t) => el('li', { text: t }))),
      el('p', { class: 'ep-cap', text: 'Check ' + REGS.agency + '\'s regulations before you apply: hunt boundaries, dates and rules change.' })));
    cards.push(el('p', {}, el('a', { href: '/plan/', text: 'See when you\'d likely draw it on your plan →' })));
    H.body.replaceChildren(...cards);
    safe(H.drawMap);
    safe(drawCost);
  }
  function drawHuntMap(box, h) {
    const W = Math.max(280, box.clientWidth || 600), Hh = Math.round(Math.min(420, W * 0.7));
    const mine = new Set(h.units.map(String));
    const sel = { type: 'FeatureCollection', features: S.geo.features.filter((f) => mine.has(String(f.properties.unit))) };
    if (!sel.features.length) { box.replaceChildren(el('p', { class: 'ep-cap', text: 'No map outline for this hunt\'s ' + Us + '.' })); return; }
    const proj = d3.geoMercator().fitExtent([[12, 12], [W - 12, Hh - 12]], sel);
    // zoom out a little so the neighbors show around the hunt
    proj.scale(proj.scale() * 0.7).translate([W / 2, Hh / 2]).center(d3.geoCentroid(sel));
    const path = d3.geoPath(proj);
    box.replaceChildren();
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${Hh}`).attr('width', '100%').attr('role', 'img').attr('aria-label', 'Map of the hunt\'s ' + Us);
    svg.append('g').selectAll('path').data(S.geo.features).join('path').attr('d', path)
      .style('fill', (f) => mine.has(String(f.properties.unit)) ? 'var(--blaze)' : 'var(--color-panel-2, #e8e4da)')
      .style('fill-opacity', (f) => mine.has(String(f.properties.unit)) ? 0.75 : 1)
      .style('stroke', 'var(--color-fg)').style('stroke-opacity', 0.35).style('stroke-width', 0.8).style('cursor', 'pointer')
      .on('click', (ev, f) => { location.href = '../unit/#u=' + encodeURIComponent(f.properties.unit); })
      .append('title').text((f) => uname(f.properties.unit));
    svg.append('g').selectAll('text').data(S.geo.features.filter((f) => path.area(f) > 300)).join('text')
      .attr('transform', (f) => { const c = path.centroid(f); return isNaN(c[0]) ? 'translate(-99,-99)' : `translate(${c[0]},${c[1]})`; })
      .attr('text-anchor', 'middle').attr('dy', '0.35em').style('font-size', '11px').style('font-weight', (f) => mine.has(String(f.properties.unit)) ? 700 : 400)
      .style('pointer-events', 'none').style('fill', 'var(--color-fg)').text((f) => f.properties.unit);
  }
  function select(u) { EP.sel = u; PICKED = true; redraw(); }
  if (VIEW === 'unit') buildUnitPage();
  else if (VIEW === 'hunt') buildHuntPage();
  else loadRegs().then((d) => { if (!d || !Object.keys(d.hunts || {}).length) { if (EP.mode === 'd') EP.mode = 'g'; drawModeBar(); return; } drawModeBar(); if (EP.mode === 'd') redraw(); else safe(drawMap); });
  redraw();
  let rt;
  new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => (VIEW === 'hunt' ? [() => H.drawMap && H.drawMap()] : VIEW === 'unit' ? [drawUnitMap, drawTrend, ...(SNOW ? [drawSnow] : [])] : [drawMap, drawScatter, drawTrend]).forEach(safe), 150); }).observe(root);
}
}

// Every titled card folds: tap its heading to hide or show the rest of the card.
// Each page remembers which cards you left shut, by the card's place on the page.
(function foldCards() {
  const root = document.querySelector('.ep');
  if (!root) return;
  const KEY = 'bgp-shut:' + location.pathname + ':' + (root.getAttribute('data-view') || 'planner');
  let shut;
  try { shut = new Set(JSON.parse(localStorage.getItem(KEY) || '[]')); } catch (e) { shut = new Set(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify([...shut])); } catch (e) { /* storage may be off */ } };
  const head = (card) => card.querySelector(':scope > h2, :scope > .ep-tablehead > h2');
  const cards = () => [...root.querySelectorAll('section.ep-card')].filter(head);
  const keyOf = (card) => (card.closest('.ep-drawmode') ? 'd' : 'g') + cards().filter((c) => !!c.closest('.ep-drawmode') === !!card.closest('.ep-drawmode')).indexOf(card);
  const set = (card, h, isShut) => {
    card.classList.toggle('ep-shut', isShut);
    h.setAttribute('aria-expanded', String(!isShut));
  };
  const mark = () => cards().forEach((card) => {
    const h = head(card);
    if (!h.classList.contains('ep-fh')) {
      h.classList.add('ep-fh');
      h.setAttribute('role', 'button');
      h.tabIndex = 0;
    }
    if (!card.dataset.fk) { card.dataset.fk = keyOf(card); set(card, h, shut.has(card.dataset.fk)); }
    else h.setAttribute('aria-expanded', String(!card.classList.contains('ep-shut')));
  });
  const toggle = (h) => {
    const card = h.closest('section.ep-card');
    const isShut = !card.classList.contains('ep-shut');
    set(card, h, isShut);
    if (isShut) shut.add(card.dataset.fk); else shut.delete(card.dataset.fk);
    save();
    if (!isShut) window.dispatchEvent(new Event('resize'));
  };
  root.addEventListener('click', (e) => {
    const h = e.target.closest('h2.ep-fh');
    if (h && !e.target.closest('a, button, input, select')) toggle(h);
  });
  root.addEventListener('keydown', (e) => {
    const h = e.target.closest && e.target.closest('h2.ep-fh');
    if (h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(h); }
  });
  let t;
  new MutationObserver(() => { clearTimeout(t); t = setTimeout(mark, 0); }).observe(root, { childList: true, subtree: true });
  mark();
})();
