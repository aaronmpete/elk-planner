// Flyway Forecast data layer, shared by /api/flyway (read) and /api/cron/flyway (refresh).
//
// Every source lands in one long table, flyway_obs: (area, day, source, metric) -> value. That is the matrix the
// model is fitted against later. /api/flyway serves the latest weather payload plus the newest water, bird and
// alert readings for each area. Each source runs on its own and fails on its own: one feed being down never
// blanks the others.
//
//   part=weather  Open-Meteo, three forecast models (GFS, ECMWF, Canada GEM): mean, spread, highs, lows,
//                 pressure, wind, snow depth. Hourly.
//   part=water    USGS Water Data API (api.waterdata.usgs.gov): latest water temperature and flow at every
//                 active stream gauge near each area. Hourly.
//   part=alerts   National Weather Service active alerts for each area. Hourly.
//   part=birds    eBird (needs EBIRD_KEY): recent duck, goose and swan sightings within 50 km. Every 3 hours.
//
// Springs, seeps and named lakes come from the USGS National Hydrography Dataset through
// pipeline/flyway_water.py into site/data/flyway-water.json (they don't change hour to hour).

// Hunting areas are WA/OR/ID/MT. AB/SK/BC areas are upstream weather only.
// Keep ids, lat and lon in step with AREAS in site/waterfowl/index.html.
export const AREAS = [
  { id: 'ab_peace', lat: 56.2, lon: -117.3, up: 1 },
  { id: 'ab_edm', lat: 53.5, lon: -113.5, up: 1 },
  { id: 'sk_sask', lat: 52.1, lon: -106.7, up: 1 },
  { id: 'ab_brooks', lat: 50.6, lon: -111.9, up: 1 },
  { id: 'bc_okan', lat: 50.3, lon: -119.3, up: 1 },
  { id: 'bc_fraser', lat: 49.1, lon: -123.0, up: 1 },
  { id: 'mt_bowd', lat: 48.4, lon: -107.6 },
  { id: 'mt_freez', lat: 47.7, lon: -112.0 },
  { id: 'mt_flat', lat: 48.0, lon: -114.2 },
  { id: 'id_koot', lat: 48.7, lon: -116.4 },
  { id: 'wa_skagit', lat: 48.4, lon: -122.4 },
  { id: 'wa_spok', lat: 47.4, lon: -117.55 },
  { id: 'wa_basin', lat: 47.13, lon: -119.28 },
  { id: 'wa_potholes', lat: 46.98, lon: -119.35 },
  { id: 'wa_tri', lat: 46.2, lon: -119.0 },
  { id: 'wa_ridge', lat: 45.8, lon: -122.75 },
  { id: 'or_will', lat: 44.9, lon: -123.1 },
  { id: 'id_treas', lat: 43.6, lon: -116.6 },
  { id: 'or_malheur', lat: 43.3, lon: -118.8 },
  { id: 'id_magic', lat: 42.6, lon: -114.5 },
  { id: 'or_klam', lat: 42.0, lon: -121.6 },
];
const HUNT = AREAS.filter((a) => !a.up);

const PAST_DAYS = 14;
const FORECAST_DAYS = 10;
const UA = 'BigGamePlanner-Flyway/2.0 (biggameplanner.com)';
const km = (a, b) => { const x = (b.lon - a.lon) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180) * 111, y = (b.lat - a.lat) * 111; return Math.hypot(x, y); };
const ymdPT = (d = new Date()) => new Date(d.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })).toISOString().slice(0, 10);
const now = () => Date.now();

async function getJSON(url, headers = {}, tries = 2) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers } });
      if (r.ok) return await r.json();
      last = new Error(`${new URL(url).host} ${r.status}`);
      if (r.status < 500 && r.status !== 429) break;
    } catch (e) { last = e; }
    await new Promise((res) => setTimeout(res, 800));
  }
  throw last;
}

// write many matrix cells in one batch
async function putObs(env, rows) {
  if (!rows.length) return;
  const st = env.DB.prepare('INSERT INTO flyway_obs (area, day, source, metric, value, note, updated) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(area, day, source, metric) DO UPDATE SET value = excluded.value, note = excluded.note, updated = excluded.updated');
  const t = now();
  for (let i = 0; i < rows.length; i += 80) {
    await env.DB.batch(rows.slice(i, i + 80).map((r) => st.bind(r.area, r.day, r.source, r.metric, r.value ?? null, r.note ?? null, t)));
  }
}

/* ---------------- weather: Open-Meteo, three models ---------------- */
const MODELS = ['gfs_seamless', 'ecmwf_ifs025', 'gem_seamless'];
const omBase = (env) => (env.OPEN_METEO_KEY ? 'https://customer-api.open-meteo.com/v1/forecast' : 'https://api.open-meteo.com/v1/forecast');

async function weather(env) {
  const areas = {}, rows = [];
  let days = null;
  for (let i = 0; i < AREAS.length; i += 7) { // smaller batches: three models per location
    const batch = AREAS.slice(i, i + 7);
    const q = new URLSearchParams({
      latitude: batch.map((a) => a.lat).join(','), longitude: batch.map((a) => a.lon).join(','),
      daily: 'temperature_2m_mean,temperature_2m_min,temperature_2m_max,wind_direction_10m_dominant,wind_speed_10m_max,pressure_msl_mean,snowfall_sum',
      hourly: 'snow_depth', models: MODELS.join(','),
      temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch', timezone: 'America/Los_Angeles',
      past_days: String(PAST_DAYS), forecast_days: String(FORECAST_DAYS),
    });
    if (env.OPEN_METEO_KEY) q.set('apikey', env.OPEN_METEO_KEY);
    let res = await getJSON(`${omBase(env)}?${q}`);
    res = Array.isArray(res) ? res : [res];
    res.forEach((r, k) => {
      const a = batch[k], d = r.daily, T = d.time;
      days = days || T;
      const pick = (v, i2) => MODELS.map((m) => d[`${v}_${m}`]?.[i2] ?? (MODELS.length === 1 ? d[v]?.[i2] : null)).filter((x) => x != null);
      const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
      const fill = (arr, fb) => { let p = fb; return arr.map((v) => (v == null ? p : (p = v))); };
      const snowDay = {};
      const hk = Object.keys(r.hourly || {}).filter((k2) => k2.startsWith('snow_depth'));
      (r.hourly?.time || []).forEach((t, i2) => {
        const vals = hk.map((k2) => r.hourly[k2][i2]).filter((x) => x != null);
        if (vals.length) snowDay[t.slice(0, 10)] = Math.max(snowDay[t.slice(0, 10)] ?? 0, mean(vals));
      });
      const t = fill(T.map((_, j) => mean(pick('temperature_2m_mean', j))), 32);
      const sd = T.map((_, j) => { const xs = pick('temperature_2m_mean', j); if (xs.length < 2) return null; const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); });
      const tmin = fill(T.map((_, j) => mean(pick('temperature_2m_min', j))), 25);
      const tmax = fill(T.map((_, j) => mean(pick('temperature_2m_max', j))), 40);
      const wd = fill(T.map((_, j) => pick('wind_direction_10m_dominant', j)[0] ?? null), 180);
      const ws = fill(T.map((_, j) => mean(pick('wind_speed_10m_max', j))), 0);
      const pr = fill(T.map((_, j) => mean(pick('pressure_msl_mean', j))), 1015);
      const sn = T.map((day) => +((snowDay[day] ?? 0) * 39.37).toFixed(1));
      areas[a.id] = {
        t: t.map((v) => +v.toFixed(1)), tmin: tmin.map((v) => +v.toFixed(1)), tmax: tmax.map((v) => +v.toFixed(1)),
        sd: sd.map((v) => (v == null ? null : +v.toFixed(1))), sn, wd: wd.map(Math.round), ws: ws.map(Math.round), pr: pr.map((v) => +v.toFixed(1)),
      };
      T.forEach((day, j) => {
        for (const [metric, arr] of [['t_mean_f', areas[a.id].t], ['t_min_f', areas[a.id].tmin], ['t_max_f', areas[a.id].tmax], ['t_spread_f', areas[a.id].sd], ['snow_in', sn], ['wind_dir', areas[a.id].wd], ['wind_mph', areas[a.id].ws], ['pressure_hpa', areas[a.id].pr]]) {
          rows.push({ area: a.id, day, source: j < PAST_DAYS ? 'openmeteo_obs' : 'openmeteo_fc', metric, value: arr[j] });
        }
      });
    });
  }
  const payload = { start: days[0], today: PAST_DAYS, n: days.length, generated: new Date().toISOString(), source: 'Open-Meteo (GFS, ECMWF, GEM)', areas };
  await env.DB.prepare('INSERT INTO flyway_snapshots (day, json, generated) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET json = excluded.json, generated = excluded.generated')
    .bind(days[PAST_DAYS], JSON.stringify(payload), now()).run();
  await putObs(env, rows);
  return { areas: Object.keys(areas).length, cells: rows.length };
}

/* ---------------- water: USGS stream gauges (temperature, flow) ---------------- */
const USGS = 'https://api.waterdata.usgs.gov/ogcapi/v0/collections';
const PARAMS = { '00010': 'water_temp_c', '00060': 'flow_cfs', '00065': 'gage_ft' };

async function usgsItems(env, path, q) {
  const headers = env.USGS_API_KEY ? { 'X-Api-Key': env.USGS_API_KEY } : {};
  const out = [];
  let url = `${USGS}/${path}/items?${new URLSearchParams({ f: 'json', limit: '1000', ...q })}`;
  for (let page = 0; url && page < 5; page++) {
    const j = await getJSON(url, headers);
    out.push(...(j.features || []));
    url = (j.links || []).find((l) => l.rel === 'next')?.href || null;
  }
  return out;
}

async function water(env) {
  const bbox = '-124.8,41.9,-104.0,49.05'; // WA, OR, ID, MT
  const rows = [], gauges = {};
  for (const [code, metric] of Object.entries(PARAMS)) {
    let feats = [];
    try { feats = await usgsItems(env, 'latest-continuous', { bbox, parameter_code: code }); } catch (e) { continue; }
    for (const f of feats) {
      const p = f.properties || {}, c = f.geometry?.coordinates;
      if (!c || p.value == null) continue;
      const id = p.monitoring_location_id || p.monitoring_location || f.id;
      const g = (gauges[id] ||= { id, lat: c[1], lon: c[0], time: p.time });
      g[metric] = +p.value;
      if (p.time > (g.time || '')) g.time = p.time;
    }
  }
  // names for the gauges we found
  const ids = Object.keys(gauges);
  try {
    const locs = await usgsItems(env, 'monitoring-locations', { bbox });
    for (const f of locs) { const id = f.id || f.properties?.id; if (gauges[id]) gauges[id].name = f.properties?.monitoring_location_name; }
  } catch (e) { /* names are a nice-to-have */ }
  const today = ymdPT(), stale = now() - 3 * 864e5, byArea = {};
  for (const a of HUNT) {
    const near = ids.map((id) => ({ ...gauges[id], d: km(a, gauges[id]) })).filter((g) => g.d <= 60 && (!g.time || Date.parse(g.time) > stale))
      .sort((x, y) => x.d - y.d).slice(0, 8);
    byArea[a.id] = near.map((g) => ({ id: g.id, n: g.name || g.id, lat: g.lat, lon: g.lon, km: Math.round(g.d), wt: g.water_temp_c ?? null, q: g.flow_cfs ?? null, h: g.gage_ft ?? null, time: g.time }));
    for (const g of near) for (const m of Object.values(PARAMS)) if (g[m] != null) rows.push({ area: a.id, day: today, source: 'usgs:' + g.id, metric: m, value: g[m], note: g.name });
    const temps = near.filter((g) => g.water_temp_c != null).map((g) => g.water_temp_c);
    if (temps.length) {
      rows.push({ area: a.id, day: today, source: 'usgs', metric: 'water_temp_c_min', value: Math.min(...temps) });
      rows.push({ area: a.id, day: today, source: 'usgs', metric: 'water_temp_c_median', value: temps.sort((x, y) => x - y)[temps.length >> 1] });
    }
  }
  await putObs(env, rows);
  await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET json = excluded.json, updated = excluded.updated').bind('water', JSON.stringify(byArea), now()).run();
  return { gauges: ids.length, cells: rows.length };
}

/* ---------------- NWS alerts ---------------- */
async function alerts(env) {
  const byArea = {}, rows = [], today = ymdPT();
  for (const a of HUNT) {
    try {
      const j = await getJSON(`https://api.weather.gov/alerts/active?point=${a.lat},${a.lon}`, { Accept: 'application/geo+json' });
      byArea[a.id] = (j.features || []).map((f) => f.properties).filter(Boolean)
        .map((p) => ({ ev: p.event, head: p.headline, sev: p.severity, on: p.onset || p.effective, end: p.ends || p.expires }));
      rows.push({ area: a.id, day: today, source: 'nws', metric: 'alerts', value: byArea[a.id].length, note: byArea[a.id].map((x) => x.ev).join('; ') || null });
    } catch (e) { /* skip this area this hour */ }
  }
  await putObs(env, rows);
  await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET json = excluded.json, updated = excluded.updated').bind('alerts', JSON.stringify(byArea), now()).run();
  return { areas: Object.keys(byArea).length };
}

/* ---------------- eBird waterfowl sightings ---------------- */
const WATERFOWL = /\b(duck|teal|wigeon|mallard|pintail|gadwall|shoveler|goose|swan|scaup|canvasback|redhead|bufflehead|goldeneye|merganser|brant|scoter|eider|whistling)\b/i;
const GEESE = /\b(goose|brant|swan)\b/i;
const DIVERS = /\b(scaup|canvasback|redhead|bufflehead|goldeneye|merganser|scoter|ruddy|ring-necked)\b/i;

async function birds(env) {
  if (!env.EBIRD_KEY) return { skipped: 'EBIRD_KEY not set' };
  const byArea = {}, rows = [], today = ymdPT();
  for (const a of HUNT) {
    try {
      const obs = await getJSON(`https://api.ebird.org/v2/data/obs/geo/recent?${new URLSearchParams({ lat: a.lat, lng: a.lon, dist: '50', back: '7', cat: 'species', includeProvisional: 'true' })}`, { 'X-eBirdApiToken': env.EBIRD_KEY });
      const wf = obs.filter((o) => WATERFOWL.test(o.comName));
      const sp = wf.map((o) => ({ n: o.comName, c: o.howMany ?? null, d: o.obsDt, loc: o.locationPrivate ? null : o.locName })).sort((x, y) => (y.c || 0) - (x.c || 0));
      const sum = (re) => wf.filter((o) => re.test(o.comName)).reduce((s, o) => s + (o.howMany || 0), 0);
      const total = wf.reduce((s, o) => s + (o.howMany || 0), 0), geese = sum(GEESE), divers = sum(DIVERS);
      byArea[a.id] = { total, geese, divers, dabblers: total - geese - divers, species: sp.slice(0, 12) };
      rows.push(
        { area: a.id, day: today, source: 'ebird', metric: 'waterfowl_count_7d', value: total },
        { area: a.id, day: today, source: 'ebird', metric: 'dabbler_count_7d', value: total - geese - divers },
        { area: a.id, day: today, source: 'ebird', metric: 'goose_count_7d', value: geese },
        { area: a.id, day: today, source: 'ebird', metric: 'diver_count_7d', value: divers },
        { area: a.id, day: today, source: 'ebird', metric: 'waterfowl_species_7d', value: wf.length },
        ...wf.map((o) => ({ area: a.id, day: today, source: 'ebird', metric: 'sp:' + o.speciesCode, value: o.howMany ?? null, note: o.comName })),
      );
    } catch (e) { /* skip this area this run */ }
  }
  await putObs(env, rows);
  await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET json = excluded.json, updated = excluded.updated').bind('birds', JSON.stringify(byArea), now()).run();
  return { areas: Object.keys(byArea).length, cells: rows.length };
}

export const PARTS = { weather, water, alerts, birds };

// run the requested parts; each one is caught on its own
export async function refresh(env, parts = ['weather', 'water', 'alerts']) {
  const out = {};
  for (const p of parts) {
    if (!PARTS[p]) continue;
    try { out[p] = await PARTS[p](env); } catch (e) { out[p] = { error: String(e.message || e) }; }
  }
  return out;
}
