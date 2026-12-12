# Big game planner

Live at https://biggameplanner.com (also https://elk-planner.pages.dev).

A static website that ranks general-season elk hunting units by hunter success, trophy bulls,
draw odds and public land, using each state's own harvest data. Live: **Idaho elk and deer**, **Washington elk and deer**.

```
site/                  the website (plain HTML/CSS/JS, no build step)
  index.html           home page: species picker, map of the West, state cards (data/states.json)
  planner.js/.css      the planner, shared by every state and species
  <state>/<species>/   one small page per planner, e.g. washington/deer/ (written by pipeline/pages.py)
  data/<st>-<species>.json  one data file per planner, e.g. wa-deer.json
  data/nav.json        which species each state has (species tabs on planner pages)
  _redirects           old /wa/ and /id/ links forward to the new pages
pipeline/              Python scripts that build site/data/
  build.py             python pipeline/build.py [wa id ...]
  common.py            ArcGIS paging, public-land overlay, map geometry, file writer
  states/wa.py         Washington elk and deer: WDFW Hunt Planner GIS service
  pages.py             writes the per-planner pages and _redirects
  states/id.py         Idaho: builds from pipeline/seed/idaho_seed.json (see below)
  migration.py         mule deer migration corridors per unit (IDFG / USGS Corridor Mapping Team)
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
| `migration` | optional migration corridors: `species`, `source`, `note` and `geo` (GeoJSON, `properties.herd` and `level`: 1 one animal, 2 up to 10%, 3 10–20%, 4 over 20% of collared animals, 9 stopover). Units then carry `migration`, `migrationBusy`, `migrationStop` (shares of the unit) and `herds` |

The planner turns on features from what the file holds: draw odds and "draw × success" when
`tagMode` is `"draw"`, a tag-area filter when it's `"area"`, a legal-elk column when units carry
`legal`, days per elk when rows carry `days`.

## Adding a state or species

1. Write `pipeline/states/<code>.py` (copy `wa.py`) so it downloads and cleans that agency's data and
   calls `write_state("<code>-<species>", config, ...)`. Set `config["state"]` (URL name, e.g.
   `montana`) and `config["species"]` (key, name and wording: `males`, `females`, `trophy` threshold).
2. Add the code to `STATES` in `pipeline/build.py` and run `python pipeline/build.py <code>`. That also
   writes the page at `site/<state>/<species>/` and updates the home page and species tabs.
3. Spot-check a few units against the agency's published report before you publish.

`sixPct` in the harvest rows is the trophy share for the species: 6+ point bulls for elk,
4+ point bucks for deer.

Point-class figures (6+ bulls, spikes) are optional: leave `spikePct`/`sixPct` null if a state
doesn't report them and those columns show blanks.

## Data notes

- **Washington**: WDFW's website blocks scripted downloads, but its public Hunt Planner GIS
  service (`geodataservices.wdfw.wa.gov`) serves the same harvest numbers as the published reports.
  No hunter counts for 2008, no point breakdown before 2008. Legal elk is the 2026 season.
- **Idaho deer**: downloaded from IDFG's Hunt Planner harvest tables (idfg.idaho.gov/ifwis/huntplanner/stats),
  2006–2025. IDFG reports mule deer and whitetail together, with a whitetail share; trophy bucks are
  4+ point mule deer and 5+ point whitetails, which IDFG has measured that way since 2016.
- **Idaho elk**: built from the dataset behind the original Idaho planner (IDFG Hunt Planner harvest
  2006–2025, 2026 nonresident draw, 2027 Nonresident Supplement), saved in `pipeline/seed/`.
  To refresh it, update the seed file or replace `load_seed()` with a live IDFG download.
- **New seasons**: the scheduled refresh re-downloads what's there, but each state script names its
  last harvest year and regulation year (`LAST_YEAR`, `REG_YEAR` in `wa.py`). Bump those when an
  agency posts a new season, then run the build.
- **Public land** is the share of each unit that is Forest Service, BLM, Bureau of Reclamation or
  Fish and Wildlife Service land (Esri USA Federal Lands). State land counts as non-public.
- **Mule deer migration** (Idaho deer): IDFG's `Mule_Deer` ArcGIS service, the corridors IDFG mapped from
  GPS-collared deer with the USGS Corridor Mapping Team. USGS's own ScienceBase downloads leave out Idaho's herds.
  26 herds, mostly southern and eastern Idaho; units with no collaring study show 0%. The planner shows a
  map layer (with a toggle), a column and a sort when the data file has a `migration` key.
- Unit figures are estimates from hunter reports. Single seasons in small units swing a lot;
  the 5- and 10-year windows are the ones to rank on.
