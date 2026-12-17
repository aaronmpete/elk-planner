// Flyway Forecast weather pull, shared by /api/flyway (read) and /api/cron/flyway (refresh).
// Pulls 14 days of observed + 10 days of forecast weather for each waterfowl area from Open-Meteo and
// stores one JSON snapshot per day in D1. The page (site/waterfowl/) does all the severity and pressure math.

// Hunting areas are WA/OR/ID/MT. AB/SK/BC areas are upstream data only.
// Keep ids, lat and lon in step with AREAS in site/waterfowl/index.html.
export const AREAS = [
  { id: 'ab_peace', lat: 56.2, lon: -117.3 },
  { id: 'ab_edm', lat: 53.5, lon: -113.5 },
  { id: 'sk_sask', lat: 52.1, lon: -106.7 },
  { id: 'ab_brooks', lat: 50.6, lon: -111.9 },
  { id: 'bc_okan', lat: 50.3, lon: -119.3 },
  { id: 'bc_fraser', lat: 49.1, lon: -123.0 },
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

const PAST_DAYS = 14;
const FORECAST_DAYS = 10;
const BATCH = 12; // Open-Meteo takes several coordinates per request

// The free endpoint is for non-commercial use. Set OPEN_METEO_KEY (paid plan) before charging for the site.
const base = (env) => (env.OPEN_METEO_KEY ? 'https://customer-api.open-meteo.com/v1/forecast' : 'https://api.open-meteo.com/v1/forecast');

async function fetchBatch(env, areas) {
  const q = new URLSearchParams({
    latitude: areas.map((a) => a.lat).join(','),
    longitude: areas.map((a) => a.lon).join(','),
    daily: 'temperature_2m_mean,wind_direction_10m_dominant,wind_speed_10m_max',
    hourly: 'snow_depth',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone: 'America/Los_Angeles',
    past_days: String(PAST_DAYS),
    forecast_days: String(FORECAST_DAYS),
  });
  if (env.OPEN_METEO_KEY) q.set('apikey', env.OPEN_METEO_KEY);
  const res = await fetch(`${base(env)}?${q}`, { headers: { 'User-Agent': 'BigGamePlanner-Flyway/1.0' } });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  return Array.isArray(j) ? j : [j];
}

function toSeries(r) {
  const days = r.daily.time;
  const snow = {}; // hourly snow depth (m) -> daily max
  r.hourly.time.forEach((t, i) => {
    const v = r.hourly.snow_depth[i];
    if (v != null) snow[t.slice(0, 10)] = Math.max(snow[t.slice(0, 10)] ?? 0, v);
  });
  const fill = (arr, fb) => arr.map((v, i) => (v == null ? (i ? arr[i - 1] ?? fb : fb) : v));
  return {
    days,
    t: fill(r.daily.temperature_2m_mean, 32).map((v) => +v.toFixed(1)),
    sn: days.map((d) => +((snow[d] ?? 0) * 39.37).toFixed(1)), // inches
    wd: fill(r.daily.wind_direction_10m_dominant, 180),
    ws: fill(r.daily.wind_speed_10m_max, 0).map((v) => Math.round(v)),
  };
}

export async function refresh(env) {
  const areas = {};
  let days = null;
  for (let i = 0; i < AREAS.length; i += BATCH) {
    const batch = AREAS.slice(i, i + BATCH);
    (await fetchBatch(env, batch)).forEach((r, k) => {
      const s = toSeries(r);
      days = days || s.days;
      areas[batch[k].id] = { t: s.t, sn: s.sn, wd: s.wd, ws: s.ws };
    });
  }
  const payload = { start: days[0], today: PAST_DAYS, n: days.length, generated: new Date().toISOString(), source: 'Open-Meteo', areas };
  // one row per day: the latest pull overwrites today's row, and old days stay for checking the model against field reports
  await env.DB.prepare('INSERT INTO flyway_snapshots (day, json, generated) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET json = excluded.json, generated = excluded.generated')
    .bind(days[PAST_DAYS], JSON.stringify(payload), Date.now()).run();
  return payload;
}
