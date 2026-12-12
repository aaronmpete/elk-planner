# Big game planner

Live at https://biggameplanner.com (also https://elk-planner.pages.dev).

A static website that ranks general-season elk hunting units by hunter success, trophy bulls,
draw odds and public land, using each state's own harvest data. Live states: **Idaho** and **Washington**.

```
site/                  the website (plain HTML/CSS/JS, no build step)
  index.html           home page: lists every state in data/states.json
  planner.js/.css      the planner, shared by every state
  wa/, id/             one small page per state (loads planner.js with data-state="wa")
  data/<state>.json    one data file per state, written by the pipeline
pipeline/              Python scripts that build site/data/
  build.py             python pipeline/build.py [wa id ...]
  common.py            ArcGIS paging, public-land overlay, map geometry, file writer
  states/wa.py         Washington: WDFW Hunt Planner GIS service
  states/id.py         Idaho: builds from pipeline/seed/idaho_seed.json (see below)
  summary.py           writes data/states.json for the home page
.github/workflows/     refresh-data.yml rebuilds the data on a schedule and commits it
```

## Run it locally

```
pip install -r pipeline/requirements.txt
python pipeline/build.py           # downloads and rebuilds every state (a few minutes)
cd site && python -m http.server   # then open http://localhost:8000
```

Downloads are cached in `pipeline/.cache/`. Delete that folder to force fresh data.

## Hosting (Cloudflare Pages)

Workers & Pages → Create → Pages → Connect to Git → pick this repo. Framework preset: **None**,
build command: **(empty)**, build output directory: **`site`**. Every push to `main` redeploys.

## Caching

The pages load `planner.css` and `planner.js` with a `?v=` tag. Bump it in `site/index.html` and
`site/<state>/index.html` when you change either file, so browsers fetch the new copy.
`site/_headers` sets Cloudflare's cache rules.

## Data format

Each `site/data/<state>.json` has:

| key | what it holds |
| --- | --- |
| `config` | labels (`unitWord`, `zoneWord`), `weapons`, `firstYear`/`lastYear`, `tagMode` (`"draw"` or `"area"`), `tagOptions`, intro text, notes, sources |
| `harvest` | `cols` + `rows`: one row per unit, weapon and year: `method, unit, year, harvest, hunters, antlered, spikePct, sixPct, days` (nulls where the agency has no figure) |
| `units` | `unit, name, zone, area` (tag area), `publicShare, areaKm2`, and `legal` (legal elk by weapon) where known |
| `zones` | the units each zone/district holds; draw states add `draw: {A: 0.42, B: null}`, `capped`, `nrTags` |
| `statewide` | the agency's statewide totals by weapon and year, if it publishes them (each hunter counted once) |
| `geo` | unit boundaries as GeoJSON (`properties.unit`), rings wound for d3 |
| `split` | optional outline drawn over the map, such as Washington's Eastside/Westside line |

The planner turns on features from what the file holds: draw odds and "draw × success" when
`tagMode` is `"draw"`, a tag-area filter when it's `"area"`, a legal-elk column when units carry
`legal`, days per elk when rows carry `days`.

## Adding a state

1. Copy `pipeline/states/wa.py` to `pipeline/states/<code>.py` and rewrite its download and
   cleanup for that agency's data. Keep the output shape the same; `common.write_state` checks it.
2. Add the code to `STATES` in `pipeline/build.py` and run `python pipeline/build.py <code>`.
3. Copy `site/wa/` to `site/<code>/` and change `data-state` and the title in its `index.html`.
4. Spot-check a few units against the agency's published report before you publish.

Point-class figures (6+ bulls, spikes) are optional: leave `spikePct`/`sixPct` null if a state
doesn't report them and those columns show blanks.

## Data notes

- **Washington**: WDFW's website blocks scripted downloads, but its public Hunt Planner GIS
  service (`geodataservices.wdfw.wa.gov`) serves the same harvest numbers as the published reports.
  No hunter counts for 2008, no point breakdown before 2008. Legal elk is the 2026 season.
- **Idaho**: built from the dataset behind the original Idaho planner (IDFG Hunt Planner harvest
  2006–2025, 2026 nonresident draw, 2027 Nonresident Supplement), saved in `pipeline/seed/`.
  To refresh it, update the seed file or replace `load_seed()` with a live IDFG download.
- **New seasons**: the scheduled refresh re-downloads what's there, but each state script names its
  last harvest year and regulation year (`LAST_YEAR`, `REG_YEAR` in `wa.py`). Bump those when an
  agency posts a new season, then run the build.
- **Public land** is the share of each unit that is Forest Service, BLM, Bureau of Reclamation or
  Fish and Wildlife Service land (Esri USA Federal Lands). State land counts as non-public.
- Unit figures are estimates from hunter reports. Single seasons in small units swing a lot;
  the 5- and 10-year windows are the ones to rank on.
