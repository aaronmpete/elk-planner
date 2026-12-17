// Flyway Forecast data layer, shared by /api/flyway (read) and /api/cron/flyway (refresh).
//
// Every source lands in one long table, flyway_obs: (area, day, source, metric) -> value. That is the matrix the
// model is fitted against later. /api/flyway serves the latest weather payload plus the newest water, bird and
// alert readings for each area. Each source runs on its own and fails on its own: one feed being down never
// blanks the others.
//
//   part=weather  Open-Meteo: up to seven forecast models (NOAA Blend, GFS, ECMWF, Canada GEM and HRDPS, German
//                 ICON, UK Met Office), each pulled separately so one bad model never blocks the rest.
//                 Weighted mean (the calibrated NOAA Blend counts double), spread, highs, lows, pressure, wind,
//                 snow depth. Hourly.
//   part=nws      National Weather Service: the official forecast (forecaster-edited 2.5 km grid) and real
//                 thermometer readings from the nearest station for the past 14 days. Hourly.
//   part=hourly   Open-Meteo best-match forecast (HRRR/NBM in the US), hour by hour around shooting light for the
//                 next 8 mornings: wind, gusts, clouds, rain/snow, fog, temperature, pressure; plus sunrise. Hourly.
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
  { id: 'wa_cnwr', lat: 46.95, lon: -119.18 },
  { id: 'wa_desert', lat: 47.05, lon: -119.55 },
  { id: 'wa_lenore', lat: 47.45, lon: -119.48 },
  { id: 'wa_banks', lat: 47.75, lon: -119.25 },
  { id: 'wa_hanford', lat: 46.62, lon: -119.45 },
  { id: 'wa_mesa', lat: 46.58, lon: -119.02 },
  { id: 'wa_ritz', lat: 47.13, lon: -118.38 },
  { id: 'wa_sprague', lat: 47.25, lon: -117.98 },
  { id: 'wa_snake', lat: 46.45, lon: -118.6 },
  { id: 'wa_walla', lat: 46.05, lon: -118.4 },
  { id: 'wa_yakima', lat: 46.3, lon: -120.15 },
  { id: 'wa_vantage', lat: 46.95, lon: -119.98 },
  { id: 'wa_wenatchee', lat: 47.35, lon: -120.15 },
  { id: 'wa_okanogan', lat: 48.4, lon: -119.55 },
  { id: 'wa_roosevelt', lat: 47.95, lon: -118.3 },
  { id: 'wa_kalispel', lat: 48.3, lon: -117.3 },
  { id: 'wa_palouse', lat: 46.75, lon: -117.4 },
  { id: 'wa_asotin', lat: 46.4, lon: -117.05 },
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

/* ---------------- weather: Open-Meteo, several models ---------------- */
// id: Open-Meteo model name; w: weight in the blend. NBM is NOAA's calibrated blend, so it counts double.
// US-only and short-range models return nothing outside their area or range; the blend uses whatever came back.
export const MODELS = [
  { id: 'ncep_nbm_conus', n: 'NOAA Blend (NBM)', w: 2 },
  { id: 'gfs_seamless', n: 'NOAA GFS', w: 1 },
  { id: 'ecmwf_ifs025', n: 'ECMWF', w: 1.5 },
  { id: 'gem_seamless', n: 'Canada GEM', w: 1 },
  { id: 'gem_hrdps_continental', n: 'Canada HRDPS 2.5 km', w: 1 },
  { id: 'icon_seamless', n: 'DWD ICON', w: 1 },
  { id: 'ukmo_seamless', n: 'UK Met Office', w: 1 },
];
const omBase = (env) => (env.OPEN_METEO_KEY ? 'https://customer-api.open-meteo.com/v1/forecast' : 'https://api.open-meteo.com/v1/forecast');
const DAILY = ['temperature_2m_mean', 'temperature_2m_min', 'temperature_2m_max', 'wind_direction_10m_dominant', 'wind_speed_10m_max', 'pressure_msl_mean'];

async function oneModel(env, model, batch) {
  const q = new URLSearchParams({
    latitude: batch.map((a) => a.lat).join(','), longitude: batch.map((a) => a.lon).join(','),
    daily: DAILY.join(','), hourly: 'snow_depth', models: model,
    temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', timezone: 'America/Los_Angeles',
    past_days: String(PAST_DAYS), forecast_days: String(FORECAST_DAYS),
  });
  if (env.OPEN_METEO_KEY) q.set('apikey', env.OPEN_METEO_KEY);
  const r = await getJSON(`${omBase(env)}?${q}`, {}, 1);
  return Array.isArray(r) ? r : [r];
}

async function weather(env) {
  const areas = {}, rows = [], used = new Set();
  let days = null;
  const mean = (xs) => { const s2 = xs.reduce((a, x) => a + x.w, 0); return s2 ? xs.reduce((a, x) => a + x.v * x.w, 0) / s2 : null; };
  for (let i = 0; i < AREAS.length; i += 11) {
    const batch = AREAS.slice(i, i + 11);
    const per = batch.map(() => ({})); // per area: metric -> day index -> [{v, w}]
    const snow = batch.map(() => ({}));
    const byModel = batch.map(() => ({})); // area -> model -> daily mean temps, to score each model later
    for (const m of MODELS) {
      let res;
      try { res = await oneModel(env, m.id, batch); } catch (e) { continue; } // that model is down or unknown
      res.forEach((r, k) => {
        if (!r?.daily?.time) return;
        days = days || r.daily.time;
        let got = false;
        for (const v of DAILY) (r.daily[v] || []).forEach((x, j) => { if (x != null) { ((per[k][v] ||= [])[j] ||= []).push({ v: x, w: m.w }); got = true; } });
        if (got) used.add(m.n);
        if (r.daily.temperature_2m_mean) byModel[k][m.id] = r.daily.temperature_2m_mean;
        (r.hourly?.time || []).forEach((t, j) => { const x = r.hourly.snow_depth?.[j]; if (x != null) { const d = t.slice(0, 10); ((snow[k][d] ||= [])).push({ v: x, w: m.w }); } });
      });
    }
    if (!days) continue;
    batch.forEach((a, k) => {
      const P = per[k], fill = (arr, fb) => { let p = fb; return arr.map((v) => (v == null ? p : (p = v))); };
      const series = (v, fb) => fill(days.map((_, j) => (P[v]?.[j]?.length ? mean(P[v][j]) : null)), fb);
      const sd = days.map((_, j) => { const xs = P.temperature_2m_mean?.[j] || []; if (xs.length < 2) return null; const m2 = mean(xs); return Math.sqrt(mean(xs.map((x) => ({ v: (x.v - m2) ** 2, w: x.w })))); });
      const nm = days.map((_, j) => P.temperature_2m_mean?.[j]?.length || 0);
      const sn = days.map((d) => { const xs = snow[k][d]; return xs?.length ? +(Math.max(...xs.map((x) => x.v)) > 0 ? mean(xs) * 39.37 : 0).toFixed(1) : 0; });
      const A = {
        t: series('temperature_2m_mean', 32).map((v) => +v.toFixed(1)), tmin: series('temperature_2m_min', 25).map((v) => +v.toFixed(1)),
        tmax: series('temperature_2m_max', 40).map((v) => +v.toFixed(1)), sd: sd.map((v) => (v == null ? null : +v.toFixed(1))), nm, sn,
        wd: series('wind_direction_10m_dominant', 180).map(Math.round), ws: series('wind_speed_10m_max', 0).map(Math.round), pr: series('pressure_msl_mean', 1015).map((v) => +v.toFixed(1)),
      };
      areas[a.id] = A;
      for (const [mid, arr] of Object.entries(byModel[k])) arr.forEach((v, j) => { if (v != null) rows.push({ area: a.id, day: days[j], source: 'om:' + mid, metric: j < PAST_DAYS ? 't_mean_f_past' : 't_mean_f_fc' + (j - PAST_DAYS), value: v }); });
      days.forEach((day, j) => {
        const src = j < PAST_DAYS ? 'openmeteo_obs' : 'openmeteo_fc';
        for (const [metric, arr] of [['t_mean_f', A.t], ['t_min_f', A.tmin], ['t_max_f', A.tmax], ['t_spread_f', A.sd], ['models_n', nm], ['snow_in', sn], ['wind_dir', A.wd], ['wind_mph', A.ws], ['pressure_hpa', A.pr]]) rows.push({ area: a.id, day, source: src, metric, value: arr[j] });
      });
    });
  }
  if (!days) throw new Error('no weather model answered');
  const payload = { start: days[0], today: PAST_DAYS, n: days.length, generated: new Date().toISOString(), source: 'Open-Meteo', models: [...used], areas };
  await env.DB.prepare('INSERT INTO flyway_snapshots (day, json, generated) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET json = excluded.json, generated = excluded.generated')
    .bind(days[PAST_DAYS], JSON.stringify(payload), now()).run();
  await putObs(env, rows);
  return { models: [...used], areas: Object.keys(areas).length, cells: rows.length };
}

/* ---------------- shooting hours: hour by hour around sunrise ---------------- */
const HOURLY = ['temperature_2m', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'cloud_cover', 'precipitation', 'snowfall', 'visibility', 'weather_code', 'pressure_msl'];

async function hourly(env) {
  const byArea = {};
  for (let i = 0; i < HUNT.length; i += 11) {
    const batch = HUNT.slice(i, i + 11);
    const q = new URLSearchParams({
      latitude: batch.map((a) => a.lat).join(','), longitude: batch.map((a) => a.lon).join(','),
      hourly: HOURLY.join(','), daily: 'sunrise,sunset',
      temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch', timezone: 'America/Los_Angeles', forecast_days: '8',
    });
    if (env.OPEN_METEO_KEY) q.set('apikey', env.OPEN_METEO_KEY);
    let res = await getJSON(`${omBase(env)}?${q}`);
    res = Array.isArray(res) ? res : [res];
    res.forEach((r, k) => {
      const H = r.hourly, out = {};
      (r.daily?.time || []).forEach((d, j) => {
        const sr = r.daily.sunrise[j], ss = r.daily.sunset[j];
        const srH = +sr.slice(11, 13);
        const hours = [];
        // from the hour before shooting light (half an hour before sunrise) to four hours after sunrise
        for (let h = srH - 1; h <= srH + 4; h++) {
          const idx = H.time.indexOf(`${d}T${String(h).padStart(2, '0')}:00`);
          if (idx < 0) continue;
          hours.push({ h, t: H.temperature_2m[idx], ws: H.wind_speed_10m[idx], wd: H.wind_direction_10m[idx], g: H.wind_gusts_10m[idx], c: H.cloud_cover[idx], p: H.precipitation[idx], sn: H.snowfall[idx], v: H.visibility[idx], wc: H.weather_code[idx], pr: H.pressure_msl[idx] });
        }
        out[d] = { sr, ss, hours };
      });
      byArea[batch[k].id] = out;
    });
  }
  await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET json = excluded.json, updated = excluded.updated').bind('hourly', JSON.stringify(byArea), now()).run();
  return { areas: Object.keys(byArea).length };
}

/* ---------------- NWS: official forecast and station readings ---------------- */
const NWS = 'https://api.weather.gov';
const geo = { Accept: 'application/geo+json' };

// ISO 8601 "2026-12-17T14:00:00+00:00/PT13H" -> [start ms, end ms]
function span(validTime) {
  const [t, d] = validTime.split('/'), s0 = Date.parse(t);
  const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(d || '') || [];
  return [s0, s0 + ((+m[1] || 0) * 24 + (+m[2] || 0)) * 36e5 + (+m[3] || 0) * 6e4];
}
const cToF = (c) => c * 9 / 5 + 32;

// Cloudflare caps outside calls per request, so NWS work is done a slice of areas at a time and merged.
async function nwsMeta(env) {
  const row = await env.DB.prepare("SELECT json, updated FROM flyway_feeds WHERE feed = 'nws_meta'").first();
  const meta = row ? JSON.parse(row.json) : {};
  const todo = HUNT.filter((a) => !meta[a.id] || now() - (meta[a.id].at || 0) > 30 * 864e5).slice(0, 8);
  if (!todo.length) return meta;
  for (const a of todo) {
    try {
      const p = (await getJSON(`${NWS}/points/${a.lat},${a.lon}`, geo)).properties;
      let station = null;
      try { const st = await getJSON(p.observationStations, geo); const f = st.features?.[0]; if (f) station = { id: f.properties.stationIdentifier, n: f.properties.name }; } catch (e) { /* no station */ }
      meta[a.id] = { grid: p.forecastGridData, station, at: now() };
    } catch (e) { /* try next time */ }
  }
  await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET json = excluded.json, updated = excluded.updated').bind('nws_meta', JSON.stringify(meta), now()).run();
  return meta;
}

const ymdLA = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });

async function nws(env) {
  const meta = await nwsMeta(env), rows = [];
  const prev = await env.DB.prepare("SELECT json FROM flyway_feeds WHERE feed = 'nws'").first();
  const byArea = prev ? JSON.parse(prev.json) : {};
  // the areas updated longest ago first, 12 per run (two calls each)
  const order = HUNT.filter((a) => meta[a.id]).sort((x, y) => (byArea[x.id]?.at || 0) - (byArea[y.id]?.at || 0)).slice(0, 12);
  for (const a of order) {
    const m = meta[a.id];
    const out = { station: m.station, fc: {}, obs: {}, at: now() };
    // official forecast: daily low and high from the gridded max/min temperature
    try {
      const g = (await getJSON(m.grid, geo)).properties;
      for (const [key, field] of [['maxTemperature', 'hi'], ['minTemperature', 'lo']]) {
        for (const v of g[key]?.values || []) {
          if (v.value == null) continue;
          const [s0, s1] = span(v.validTime), d = ymdLA(key === 'maxTemperature' ? s0 + (s1 - s0) / 2 : s1 - 36e5);
          (out.fc[d] ||= {})[field] = +cToF(v.value).toFixed(1);
        }
      }
      for (const [d, v] of Object.entries(out.fc)) for (const [f, x] of Object.entries(v)) rows.push({ area: a.id, day: d, source: 'nws_fc', metric: f === 'hi' ? 't_max_f' : 't_min_f', value: x });
    } catch (e) { /* forecast unavailable this hour */ }
    // station readings: daily mean, low, high from hourly observations
    if (m.station) {
      try {
        const start = new Date(now() - PAST_DAYS * 864e5).toISOString();
        const j = await getJSON(`${NWS}/stations/${m.station.id}/observations?start=${encodeURIComponent(start)}&limit=500`, geo);
        const by = {};
        for (const f of j.features || []) { const p = f.properties, c = p?.temperature?.value; if (c == null) continue; (by[ymdLA(Date.parse(p.timestamp))] ||= []).push(cToF(c)); }
        for (const [d, xs] of Object.entries(by)) {
          if (xs.length < 12) continue; // need most of the day to trust a daily figure
          const o = { lo: +Math.min(...xs).toFixed(1), hi: +Math.max(...xs).toFixed(1), mean: +(xs.reduce((s2, x) => s2 + x, 0) / xs.length).toFixed(1), n: xs.length };
          out.obs[d] = o;
          rows.push({ area: a.id, day: d, source: 'nws_obs:' + m.station.id, metric: 't_mean_f', value: o.mean }, { area: a.id, day: d, source: 'nws_obs:' + m.station.id, metric: 't_min_f', value: o.lo }, { area: a.id, day: d, source: 'nws_obs:' + m.station.id, metric: 't_max_f', value: o.hi });
        }
      } catch (e) { /* station quiet this hour */ }
    }
    byArea[a.id] = out;
  }
  await putObs(env, rows);
  await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET json = excluded.json, updated = excluded.updated').bind('nws', JSON.stringify(byArea), now()).run();
  return { areas: Object.keys(byArea).length, cells: rows.length };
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
  // names for the gauges near our areas: looked up in small boxes, kept so later runs skip them
  const ids = Object.keys(gauges);
  const nm = await env.DB.prepare("SELECT json FROM flyway_feeds WHERE feed = 'usgs_names'").first();
  const names = nm ? JSON.parse(nm.json) : {};
  const want = HUNT.filter((a) => ids.some((id) => !names[id] && km(a, gauges[id]) <= 60)).slice(0, 12);
  for (const a of want) {
    const d = 0.6;
    try {
      const locs = await usgsItems(env, 'monitoring-locations', { bbox: `${a.lon - d * 1.4},${a.lat - d},${a.lon + d * 1.4},${a.lat + d}` });
      for (const f of locs) { const id = f.id || f.properties?.id; const n = f.properties?.monitoring_location_name; if (id && n) names[id] = n; }
    } catch (e) { /* try next run */ }
  }
  if (want.length) await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET json = excluded.json, updated = excluded.updated').bind('usgs_names', JSON.stringify(names), now()).run();
  for (const id of ids) if (names[id]) gauges[id].name = names[id];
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

export const PARTS = { weather, hourly, nws, water, alerts, birds };

// Called on page loads: refresh at most one stale feed in the background, so the site stays current from its own
// traffic even if the scheduled job isn't running. A short lock keeps simultaneous visitors from doubling up.
const STALE = { weather: 70, hourly: 60, nws: 20, water: 70, alerts: 70, birds: 180 }; // minutes
export async function refreshIfStale(env) {
  const snap = await env.DB.prepare('SELECT generated FROM flyway_snapshots ORDER BY day DESC LIMIT 1').first();
  const feeds = Object.fromEntries(((await env.DB.prepare('SELECT feed, updated FROM flyway_feeds').all()).results || []).map((f) => [f.feed, f.updated]));
  const age = { weather: snap ? now() - snap.generated : Infinity };
  for (const p of ['hourly', 'nws', 'water', 'alerts', 'birds']) age[p] = feeds[p] ? now() - feeds[p] : Infinity;
  if (!env.EBIRD_KEY) delete age.birds;
  const due = Object.keys(age).filter((p) => age[p] > STALE[p] * 6e4).sort((x, y) => age[y] / STALE[y] - age[x] / STALE[x]);
  for (const p of due) {
    if (feeds['lock_' + p] && now() - feeds['lock_' + p] < 4 * 6e4) continue;
    await env.DB.prepare('INSERT INTO flyway_feeds (feed, json, updated) VALUES (?, ?, ?) ON CONFLICT(feed) DO UPDATE SET updated = excluded.updated').bind('lock_' + p, '{}', now()).run();
    return refresh(env, [p]);
  }
  return null;
}

// run the requested parts; each one is caught on its own
export async function refresh(env, parts = ['weather', 'water', 'alerts']) {
  const out = {};
  for (const p of parts) {
    if (!PARTS[p]) continue;
    try { out[p] = await PARTS[p](env); } catch (e) { out[p] = { error: String(e.message || e) }; }
  }
  return out;
}
