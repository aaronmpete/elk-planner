# Big game planner

Live at https://biggameplanner.com (also https://elk-planner.pages.dev).

A static website that ranks elk and deer hunting units by hunter success, trophy bulls,
draw odds and public land, using each state's own harvest data. Live: **Idaho**, **Montana**, **Oregon**, **Washington** and **Wyoming** elk and deer.

```
site/                  the website (plain HTML/CSS/JS, no build step)
  index.html           home page: species picker, map of the West, state cards (data/states.json)
  planner.js/.css      the planner, shared by every state and species
  <state>/<species>/   one small page per planner, e.g. washington/deer/ (written by pipeline/pages.py)
  <state>/<species>/unit/<unit>/  one page per unit with its own title and a plain-HTML harvest summary,
                       for search engines (written by pipeline/seo.py); unit/#u=… still works for old links
  sitemap.xml, robots.txt  written by pipeline/seo.py
  data/<st>-<species>.json  one data file per planner, e.g. wa-deer.json
  data/nav.json        which species each state has (species tabs on planner pages)
  _redirects           old /wa/ and /id/ links forward to the new pages
pipeline/              Python scripts that build site/data/
  build.py             python pipeline/build.py [wa id ...]
  common.py            ArcGIS paging, public-land overlay, map geometry, file writer
  states/wa.py         Washington elk and deer: WDFW Hunt Planner GIS service
  pages.py             writes the per-planner pages and _redirects
  seo.py               unit pages, canonical/social tags, sitemap.xml, robots.txt (runs after pages.py;
                       python pipeline/seo.py runs it alone)
  states/id.py         Idaho: builds from pipeline/seed/idaho_seed.json (see below)
  states/mt.py         Montana elk and deer: MyFWP harvest estimates and FWP hunting district boundaries
  states/wy.py         Wyoming elk and deer: WGFD harvest reports (PDF) and WGFD hunt area boundaries
  summary.py           writes data/states.json for the home page
  migration.py         USGS ungulate migration maps laid over each planner's units (see below)
  regs.py              seasons, rules and draw hunts for each unit (see below)
  land.py              state land and Idaho Access Yes! for each unit (see below)
  records.py           record-book counties laid over units (see below)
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

## Migration maps (USGS)

`pipeline/migration.py` downloads the USGS Corridor Mapping Team's *Ungulate Migrations of the Western
United States* data releases (ScienceBase, volumes 1–6, about 525 MB of zips, cached in
`pipeline/.cache/usgs/`) and keeps the elk and mule deer winter ranges, migration corridors (low,
medium and high use) and stopovers that touch each planner's units. A deer planner gets the mule deer
herds. `build.py` runs it after the state scripts, and it finds new volumes by searching ScienceBase,
so the scheduled refresh picks them up. Run it alone with `python pipeline/migration.py [wa id]`.

It writes two files per planner:

| file | what it holds |
| --- | --- |
| `<st>-<species>-migration.json` | `herds` (name, home states, volume, ScienceBase link, which map types exist) and `units`: per unit the herds in it (`w`/`c`/`s` = share of the unit that is that herd's winter range, corridor, stopover) and the unit totals `winter`, `corridor`, `high` (high-use corridor), `stopover`, `wc` (winter range or corridor) |
| `<st>-<species>-migration-map.json` | the habitat polygons near the state as GeoJSON (`h` herd index, `t` type, `l` corridor use level 1–3), for the unit page's satellite map |

The planner marks units with migration habitat on the map (blue dots, not a filter) and adds a "Winter range or corridor" column, the unit pages add a
Migration section and a map layer. If either file is missing, the page works as before.

Notes: a herd counts for a unit once its mapped habitat covers 1 km² of it (`MIN_KM2`). Shares use the
simplified unit outlines in the data files. Line files (single animals' routes) are skipped; volume 5
names the Owyhee elk corridor polygons "migration routes", and those count as corridors. Where a herd
is mapped in two volumes (Washington's Wenatchee mule deer, volumes 3 and 4), the newer one is used.
Whitetail herds (Washington's Selkirk) and annual-range files are left out. If ScienceBase can't be
reached, the build keeps the existing migration files.

## Seasons, rules and draw hunts

`pipeline/regs.py` writes `<st>-<species>-regs.json` for each planner. It holds every unit's general seasons
(dates, legal animal, who can hunt, notes, the part of the unit when it isn't unit-wide) and the draw hunts
that cover the unit (Washington special permits, Idaho controlled hunts), with permits, draw results
and last season's success, plus links to the agency's pages.

- **Washington**: WDFW's Hunt Planner GIS service, the regulation table for `WA_YEAR`. Elk and deer area
  seasons and permits are placed in the GMUs they overlap. Draw odds are last season's permits ÷
  applications for a hunt with the same number and name (WDFW's draw is weighted by points).
- **Idaho**: IDFG Hunt Planner. Its list API gives each unit's hunts, then one page per hunt (about
  1,000, a few minutes) gives restrictions, the current year's draw (first choice, resident and
  nonresident) and last season's harvest.
- Bump `WA_YEAR` and `ID_YEAR` in `regs.py` when the agencies post the next year's seasons.

Unit pages show these under "Seasons and rules", with a switch between general seasons and draw hunts.
The planner pages have the same switch in the header: the draw view ranks every hunt by draw odds,
success and odds × success, with a map of the easiest draw in each unit. If an agency can't be reached,
the build keeps the last files.

## State land, access and flags

`pipeline/land.py` writes `site/data/land-<st>.json`: each unit's share of federal land, state trust land
(WA DNR, Idaho Dept. of Lands), state wildlife-agency land (WDFW, IDFG) and all of it together, from
PAD-US 4.1 (land marked closed to the public and state parks left out) and the same Esri federal layer.
Idaho units also list Access Yes! properties open for big game, from IDFG's public Access Yes! layer
(its GIS server, gisportal-idfg.idaho.gov). The planner's "Public land" is then federal + state, with
Federal land and State land columns beside it.

`regs.py` adds `flags` to each unit: chronic wasting disease rules, closed areas and motor vehicle rules,
in the agency's own words from the season notes. Washington's CWD rules aren't in its season table,
so Region 1 GMUs (100-series) get WDFW's 2025 CWD rule text; update `add_flags` if WDFW changes them.

Idaho deer units carry the nonresident general-tag draw results (`nrDraw`, first choice, regular and
whitetail tags) read from IDFG's draw PDF (`NR_DRAW_YEAR` in `states/id.py`).

Washington odds by preference points aren't shown: WDFW's per-point drawing results stopped being
published in 2021, so the draw view shows permits ÷ applications and explains the points system.

## Record books and trophy units

Boone and Crockett and Pope and Young keep county records in paid searches, so the site uses published
figures only. `pipeline/records.py` holds a hand-kept table (`RECORD_COUNTIES`, now the B&C Top 125 trophy
counties that apply: Clallam for Roosevelt's elk, Lewis and Pierce for blacktail) and writes
`site/data/records-<st>.json` with the units each county covers. Add rows to extend it; check the clubs'
terms before publishing figures from their paid tools.

The planners also mark the top 10% of units for trophy share (6+ bulls, 4+ bucks) over the last 10
seasons, all weapons together, among units with at least 30 antlered animals measured, computed in
the browser from the harvest data.

## Shortlist, compare and deadlines

Stars on the planner tables, draw-hunt tables and unit pages save units and hunts to a shortlist in the
browser (localStorage `bgp-shortlist`). `/compare/` (`site/compare/`) shows them side by side, makes a
share link (the list rides in the URL) and lists the application deadlines from `site/data/deadlines.json`,
with a calendar (.ics) download; `/deadlines/` (`site/deadlines/`) lists every state's deadlines, linked from every page header. **`deadlines.json` is edited by hand**: when an agency posts next
year's dates, update them and set `confirmed: true`.

Unit pages also have KML and GPX downloads of the unit outline (simplified, for onX, Google Earth or a
GPS), and the planner tables have hunters per square mile.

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
- **Montana**: MyFWP's harvest estimates (myfwp.mt.gov, CSV for every district, 2004 on) and FWP's deer/elk/lion
  hunting districts (fwp-gis.mt.gov). FWP doesn't split hunters by weapon, so the Montana planners switch
  between residents, nonresidents and everyone. FWP gives hunter numbers only in some years (alternating by
  species); years with harvest but no hunters are left out, so the elk planner currently ends in 2024 and the
  deer planner in 2025. Only today's 139 districts are kept; retired districts' older rows are dropped. Montana
  state land comes from BLM's Surface Management Agency layer (PAD-US is missing most of it). Montana's
  regs file (`regs.py`, `MT_YEAR`) holds FWP's permit and B-license drawings with odds by bonus points
  (FWP's detailed bonus-point statistics PDFs); FWP's season dates aren't machine-readable, so unit pages
  link to its hunting guide for them. Bump `LAST_YEAR` in `mt.py` each season.
- **New seasons**: the scheduled refresh re-downloads what's there, but each state script names its
  last harvest year and regulation year (`LAST_YEAR`, `REG_YEAR` in `wa.py`). Bump those when an
  agency posts a new season, then run the build.
- **Public land** is the share of each unit that is Forest Service, BLM, Bureau of Reclamation or
  Fish and Wildlife Service land (Esri USA Federal Lands). State land counts as non-public.
- Unit figures are estimates from hunter reports. Single seasons in small units swing a lot;
  the 5- and 10-year windows are the ones to rank on.

## Ranking units

The planner's "Rank units by" menu defaults to **Best match for my priorities**: the hunter picks any of easy draw (nonresidents in draw states), high success, big bulls/bucks, low pressure, public land and migration habitat. Each pick is turned into a 0–100 percentile among the units shown with 25+ hunters a year, and the score is their average (`scoreRows` in `site/planner.js`; picks are kept in the link as `k=`). Low pressure is hunters for the weapon per square mile of public land. Units averaging under 25 hunters a year sort below the rest for every rate.

## Oregon

`pipeline/states/or.py` reads ODFW's yearly "Estimated Harvest by Zone, Wildlife Management Unit and Hunt" PDFs (elk and buck deer; archery, muzzleloader and any legal weapon), 2015 on, from www.dfw.state.or.us (2015–2024) and myodfw.com (2025 on). File names and column layouts change most years: add each new year to `pdf_url()` (and `schema()` if the columns change) and bump `LAST_YEAR`. 2015–2017 have no days hunted; 2018 has no antler point classes. General seasons feed the planner; controlled-hunt rows are cached for `regs.py`, which adds draw odds and odds by preference points from ODFW's Preference Point Draw Reports (`OR_DRAW`, newest first; read with pdfplumber; each hunt uses the newest report that has it, and hunts new in the newest draw with no harvest yet are listed without units). ODFW reports the point draw (75% of tags) by point class; the 25% random draw is spread evenly over the applicants left, so odds by points are estimates. Unit boundaries come from ODFW's WildlifeManagementUnits map service (nrimp.dfw.state.or.us). From 2026 Eastern Oregon controlled buck hunts use new Deer Hunt Areas, so older deer hunt numbers won't match.

## Wyoming

`pipeline/states/wy.py` reads WGFD's yearly harvest reports (elk from 2020, mule deer and white-tailed deer from 2021 on WGFD's site; 2007 on from `pipeline/seed/wy_history.json`, see below) with pdfplumber. Add each new year's WGFD media id to `REPORTS` and bump `LAST_YEAR`. The "by Hunt Area" tables list each license type, then the area's totals split by residents and nonresidents, so the Wyoming planners switch between everyone, residents and nonresidents (weapons aren't split by hunter). Two layouts are handled: to 2024 (success as a %, then days per animal, then days) and from 2025 (days, success, days per animal). WGFD reports no antler points, so trophy rankings are hidden for Wyoming (`HAS6` in planner.js). The deer planner's hunters and success are mule deer; the whitetail share comes from the whitetail table. Elk and deer use different hunt area maps (ElkHuntAreas and 2026_Deer_Hunt_Areas on services6.arcgis.com), so land and wildfire files are per planner (`land-wy-elk.json`, `fire-wy-deer.json`; `PER_SPECIES` in land.py). Zones are WGFD's nonresident general license regions.

`regs.py` builds the draw view from WGFD's demand reports (`WY_DRAW`: media ids per year for the nonresident regular and special preference point and random draws, the resident draw, and the cow/calf and doe/fawn draws; add the next year's ids at the top). Hunts are area and license type (`7-1`); nonresident region general licenses are `Gen-W` and so on, listed for the region's general-season areas. Resident odds are quota ÷ first-choice applicants. Nonresident odds by points add the 25% random share spread evenly, like Oregon's; "< N" levels (party averages) are kept as N−0.5 and the final "below the cut" row as 0. Special (higher fee) odds are a note under each hunt.

Older years: WGFD took its pre-2020 reports offline, but the Internet Archive kept copies (harvest reports 2007–2018 for elk and 2007–2020 for deer, missing elk 2019; draw reports 2010–2018). `pipeline/wy_history.py <folder>` parses a folder of those PDFs into `pipeline/seed/wy_history.json` (its docstring lists the file names and Wayback addresses), which wy.py and regs.py read for every year the current site doesn't cover. Hunt areas have been renumbered and merged over the years, so a year's row for an area is used only when WGFD's report gives it today's name (`same_name`). Mule deer corridors that WGFD has designated (Baggs, Platte Valley, Sublette) come from WGFD's own layers in migration.py; USGS's Wyoming files are mostly routes drawn as lines, which are skipped.

## Fees

`site/data/fees.json` (edited by hand, like deadlines.json) holds each state's license, tag, application and point fees for elk and deer, residents and nonresidents, copied from the agencies' own fee pages (linked in the file). Each line is `apply` (paid up front, not refunded), `hunt` (needed in the field) or `opt` (optional or an alternative). The planner's "What it costs" card sums them for the hunters picked: Residents/Nonresidents in Montana and Wyoming, the resident switch in Idaho, both elsewhere. Update it when agencies post new prices (Wyoming and Montana each license year; Oregon's schedule steps up in 2028).

## Record books

`pipeline/records.py` flags units that overlap record-book counties. Two sources: the Boone and Crockett Top 125 trophy counties (2012, kept by hand in `RECORD_COUNTIES`; Washington and Oregon blacktail and Roosevelt elk counties), and for Montana the state's own record book (FWP trophy records search on myfwp.mt.gov), which takes in every B&C and Pope and Young entry from Montana with its county. Montana counties among the state's top 10 for elk, mule deer or whitetail in either club are flagged, with all-time and since-2000 entry counts. Idaho's state list (idfg.idaho.gov/hunt/records) is offline at the moment; add it the same way when IDFG brings it back.

## Draw hunt history and the averaging window

`regs.py` gives each draw hunt a `hist`: `{year: {a: applicants, d: drawn, ra/rd/na/nd: resident and nonresident, h: hunters, k: harvest, m: antlered, t: trophy-class antlered, p4/p5: Washington 4+ and 5+ point bucks}}`. Washington: WDFW's special permit harvest layer, 2015 on, matched by hunt number and name. Idaho: every season listed on each IDFG hunt page (harvest and first drawing), matched by hunt number. Oregon: the controlled-hunt rows of every harvest summary (2015 on) and every draw report read. Montana permits keep only the latest drawing for now. The planner's draw view and unit pages pool these over the averaging window (`huntWin` in `site/planner.js`): odds are all drawn ÷ all applicants, success all kills ÷ all hunters; odds by points stay the newest draw.

## Wildfire history

`pipeline/fire.py` reads the National Interagency Fire Center's fire perimeters: the Interagency Fire Perimeter History through 2019 and the WFIGS interagency perimeters from 2020 (wildfires only), fires of 100+ acres since 25 years back. Records for the same fire and year are merged. For each unit it writes the share burned in three age bands counted back from the current year (fresh 0–2 years, forage 3–10, older 11–25; each acre counted once in its most recent burn) and the largest fires, to `site/data/fire-<st>.json`; `fire-<st>-map.json` holds simplified perimeters of 1,000+ acre fires for the unit maps. The planner adds a "Recent burns" priority (forage-band share), a 🔥 tooltip line, a Wildfire history section on unit pages and a wildfire layer on unit maps. Burn severity (MTBS) isn't used yet.

## Point creep and the application plan

For preference-point draws (Oregon, and Wyoming nonresidents), `pipeline/regs.py` keeps each hunt's points
needed in every draw on record (`cut` in the regs files: the lowest point level from which every level up drew
at least half its applicants; Wyoming 2021–2026, Oregon 2024–2026). The draw view shows it with its trend, and,
once you enter your points, the year you'd likely draw.

`/plan/` (site/plan/plan.js) builds a year-by-year plan from the draw hunts on your shortlist, your points, a
home state (resident or nonresident in each state) and a yearly budget: when you'd likely draw, where to build
points meanwhile, the chance of drawing weighted and random hunts by each year, and each year's cost from fees.json.

## Water: springs and wallows

`pipeline/water.py` pulls every spring and seep in the USGS National Hydrography Dataset (NHDPoint, FType 458)
and every place named a wallow in USGS GNIS (e.g. "Elk Wallow Spring"; Wallowa names left out), counts them per
unit (`site/data/water-<key>.json`: springs, wallows, springs per square mile) and writes the points for the unit
map's "Springs and wallows" layer (`water-<key>-map.json`, loaded only when the layer is turned on). Mapped water
only: some springs dry up by late summer, and how thoroughly USGS mapped springs varies from one area to the next.

## Seasonal ranges

`pipeline/ranges.py` brings in the seasonal ranges each state agency maps for elk and deer, generalized
outlines built from surveys, collar studies and biologists' judgement (no individual animals or dates):

- Wyoming (WGFD seasonal ranges): spring–fall, winter, crucial winter and yearlong range, elk and mule deer.
- Montana (FWP big game distribution): general range and winter range, elk and mule deer.
- Oregon (ODFW): winter range for eastern Oregon only, elk and deer.
- Washington (WDFW Priority Habitats and Species, public view): concentration areas (mostly winter range),
  calving areas and migration areas, elk and deer. Patchy: many GMUs have none mapped.
- Idaho's statewide seasonal-range maps need an IDFG login, so Idaho has no seasonal range yet (the USGS
  migration layer still covers its mapped herds).

Each unit gets its share of each class (`site/data/range-<state>-<species>.json`), shown as the Fall/General
range and Winter range columns and a Seasonal range card; the outlines (`range-<state>-<species>-map.json`)
load only when the unit map's Seasonal range layer is turned on.

## Snow on the ground

`pipeline/snow.py` uses NOAA's SNODAS snow model (NSIDC data set G02158, daily, about 1 km, fall 2003 on).
For every unit it works out, week by week from September 1 to December 31, the share of the unit with
6 inches or more of snow and the average depth: a typical year (median), a low-snow year (20th percentile)
and a big-snow year (80th). Where seasons have dates (Idaho, Washington), each general season and draw hunt
gets the same figures for its own dates. Each unit is also split into its lower, middle and upper third by
elevation (USGS 3DEP, averaged to the snow grid and cached as `dem.npz`), with weekly snow for each third and
the upper third's figure for each season and hunt. Output: `site/data/snow-<state>-<species>.json`.
The unit map's snow layer comes from `site/data/snowmap/w00.png`…`w17.png`: one transparent image per week for
the whole West, shading each square by its typical snow depth that week (the median of every season: 1–6, 6–12, 12–24, 24+ in).

Each day's grid is about 15 MB, so the regular build keeps the existing snow files. To rebuild (once a year,
after December), run `SNOW=1 python pipeline/build.py` or `python pipeline/snow.py`; it fetches every second
day it doesn't already have into `pipeline/.cache/snodas` (set `SNODAS_DIR` to keep them elsewhere).

## Accounts

Free accounts (sign in with Google or an emailed one-time link) keep a hunter's shortlist, points (per planner) and planner settings in sync across devices, and can email deadline reminders.

- **API:** Cloudflare Pages Functions in `functions/api/` (`me`, `data`, `logout`, `auth/email`, `auth/verify`, `auth/google`, `auth/google/callback`, `cron/reminders`), with shared helpers in `_lib.js`. Sessions are random tokens in an HttpOnly cookie, stored hashed; sign-in links are one-time and expire in 20 minutes; state-changing calls must come from the site's own origin.
- **Database:** D1 `bgp-accounts`, bound as `DB` in `wrangler.toml`; schema in `db/schema.sql`.
- **Browser:** `site/account.js` (on every page) adds the Sign in / Account link and mirrors `bgp-shortlist`, `bgp-points` and `bgp-settings` from localStorage to the account; signed-out use is unchanged. The account page is `site/account/`.
- **Secrets** (Cloudflare Pages > Settings > Variables and Secrets): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (Google OAuth web client; redirect URI `https://biggameplanner.com/api/auth/google/callback`), `RESEND_API_KEY` (Resend, with biggameplanner.com verified as a sending domain), `CRON_SECRET`.
- **Reminders:** `.github/workflows/reminders.yml` calls `/api/cron/reminders` daily with the repository secret `CRON_SECRET` (same value as in Cloudflare). Each hunter with reminders on gets one email 7 days and 1 day before each deadline in `deadlines.json`, for the states on their shortlist (all states if it's empty).
- **Local testing:** `npx wrangler d1 execute bgp-accounts --local --file db/schema.sql`, then `npx wrangler pages dev`.

## Flyway Forecast (waterfowl)

`site/waterfowl/` is a waterfowl migration forecast for Washington, Oregon, Idaho and Montana. It maps a
weather severity index (after Schummer et al. 2010) and the freeze line on a Leaflet topo map, scores migration
pressure for each hunting area day by day, models when ponds, lakes and reservoirs freeze, ranks the best spots,
and lets hunters save areas, set alert levels and log field reports (saved in the browser for now).

### Data sources: the matrix

Every reading lands in D1 table `flyway_obs` as one row per (area, day, source, metric). That long table is the
matrix the model gets fitted against once a season of data and field reports has built up.

| source | what | how often | file |
| --- | --- | --- | --- |
| Open-Meteo, seven models (NOAA Blend x2, GFS, ECMWF, Canada GEM and HRDPS, DWD ICON, UK Met Office), each pulled separately | weighted mean, low, high, model spread, snow depth, wind, pressure; every model's temps also stored on their own for scoring | hourly | `functions/api/_flyway.js` `weather` |
| National Weather Service | official forecaster-edited lows and highs (blended 40% into the next 7 days); real station readings for the past 14 days (replace modeled past days) | hourly | `nws` |
| USGS Water Data API (`api.waterdata.usgs.gov`) | latest water temperature, flow and gage height at active stream gauges within 60 km | hourly | `water` |
| National Weather Service | active alerts (cold, storms, wind chill) per area | hourly | `alerts` |
| eBird | latest count of each duck, goose and swan species within 50 km, past 7 days | every 3 hours | `birds` (needs `EBIRD_KEY`) |
| USGS National Hydrography Dataset | springs and seeps (FType 458) and the biggest named lakes and reservoirs within 40 km | monthly | `pipeline/flyway_water.py` -> `site/data/flyway-water.json` |
| WDFW small game harvest reports | duck, late goose and September goose harvest, hunters and days by county, 2013 on | monthly | `pipeline/flyway_harvest.py` -> `site/data/flyway-harvest.json` |
| Open-Meteo historical weather (ERA5) | every past season since 2013 run through the same severity, ice and pressure math: freeze dates, push days by week | monthly | `pipeline/flyway_history.py` -> `site/data/flyway-history.json` |
| Hunters | field reports | as posted | browser for now |

USGS's old WaterServices API shuts down in Feb 2027, so gauges use the new Water Data API. Ducks Unlimited and
onX aren't scraped (their terms forbid it).

| piece | what it does |
| --- | --- |
| `functions/api/flyway.js` | `GET /api/flyway`: latest weather snapshot plus the newest water, alert and bird feeds |
| `functions/api/cron/flyway.js` | `POST /api/cron/flyway?parts=weather,water,alerts` (or `birds`) with `X-Cron-Secret` |
| `.github/workflows/flyway.yml` | hourly weather, NWS, water and alerts as separate requests; birds every 3 hours |
| `.github/workflows/flyway-history.yml` | history, harvest and springs: monthly, by hand, and on any change to the Flyway pipeline; commits to `site/data/` |
| `db/schema.sql` | `flyway_snapshots` (weather by day), `flyway_obs` (the matrix), `flyway_feeds` (latest per feed) |

Secrets in the Pages project: `CRON_SECRET` (already set), `EBIRD_KEY` (free from ebird.org/api/keygen),
optional `USGS_API_KEY` (higher USGS rate limits), and `OPEN_METEO_KEY` once the site charges money (Open-Meteo's
free API is for non-commercial use). Each feed runs and fails on its own.

Open water: the page models when each area's still water locks up. Shallow marsh (1-2 ft), lakes (~10 ft) and
big reservoirs (~40 ft) cool toward the air temperature at a rate set by depth and wind, then grow ice by Stefan's
law (square root of freezing degree-days; slower under snow). When most still water is frozen the area's status
becomes "Moving water" (birds concentrate on creeks, rivers, springs and spring creeks); it's a true "Lock-up"
only when creeks freeze too and there's no big river. Named waters per area are fields in `AREAS`: `riv` (big river), `cr` (creek; `crsf:1` = spring-fed, never
locks), `spr` (spring creek, always open), `lk`/`rs` (named lake or reservoir, with depth `d` in meters).
Example: Columbia Basin has Moses Lake (~18 ft), Crab Creek (spring-fed) and Rocky Ford Creek.

Coverage: Alberta, Saskatchewan and BC areas (`src:1` in the page) are pulled only as upstream data; they show
as diamonds on the map but can't be selected. To add a hunting area, add the same `id`, `lat` and `lon` to
`AREAS` in both `site/waterfowl/index.html` (which also needs a name, state and December normal temperature)
and `functions/api/_flyway.js`.

If the API fails on the real site the page shows "weather is down" and never falls back to its sample
scenario; the sample only shows outside biggameplanner.com, gameplanner.com, elk-planner.pages.dev and localhost.
Weather over 3 hours old is flagged as out of date.

Before charging for the site: Open-Meteo's free API is for non-commercial use. Buy their API plan and set the
`OPEN_METEO_KEY` secret in the Pages project; the pull switches to the paid endpoint automatically.
