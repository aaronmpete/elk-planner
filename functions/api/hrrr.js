// GET: the start time of the newest HRRR model run whose forecast radar the Iowa Environmental Mesonet has finished
// drawing (all 18 hours of it), so the map can ask for frames from that exact run and label them with the right times.
export async function onRequestGet() {
  try {
    const r = await fetch('https://mesonet.agron.iastate.edu/data/gis/images/4326/hrrr/refd_1080.json', { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) throw new Error('IEM ' + r.status);
    const j = await r.json();
    const init = j && j.model_init_utc;
    if (!init || isNaN(Date.parse(init))) throw new Error('no run time');
    return new Response(JSON.stringify({ init }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' } });
  } catch (e) {
    return new Response(JSON.stringify({ init: null }), { status: 502, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }
}
