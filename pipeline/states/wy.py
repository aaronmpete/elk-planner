"""Wyoming: WGFD harvest estimates by hunt area (elk, mule deer and white-tailed deer, 2020 on) and WGFD's
elk and deer hunt area boundaries.

Harvest: WGFD's yearly harvest reports (made with the Wyoming Survey & Analysis Center), one PDF per species
group. The "by Hunt Area" table lists every license type in each area (General, and limited quota Types 1-9),
then the area's totals split by residents and nonresidents. Weapons aren't split by hunters, so the Wyoming
planners switch between residents, nonresidents and everyone, like Montana's.
Boundaries: WGFD's ElkHuntAreas and 2026_Deer_Hunt_Areas feature services (services6.arcgis.com).
The license-type rows are kept for regs.py, which builds the draw view.
"""
import collections
import copy
import json
import os
import re
import urllib.request

from common import (CACHE, arcgis_query, cached, d3_geometry, federal_lands, harvest_row, public_shares,
                    write_state)

GIS = "https://services6.arcgis.com/cWzdqIyxbijuhPLw/ArcGIS/rest/services"
LAYERS = {"elk": GIS + "/ElkHuntAreas/FeatureServer/0/query", "deer": GIS + "/2026_Deer_Hunt_Areas/FeatureServer/0/query"}
MEDIA = "https://wgfd.wyo.gov/media/{}/download"
# WGFD media ids for each harvest report (wgfd.wyo.gov/hunting-trapping/harvest-reports-surveys). Add the next
# year's ids here when WGFD posts them (usually in spring), and bump LAST_YEAR.
REPORTS = {"elk": {2020: 19491, 2021: 22080, 2022: 27414, 2023: 29195, 2024: 32051, 2025: 33482},
           "deer": {2021: 22079, 2022: 27413, 2023: 29194, 2024: 31996, 2025: 33467}}
LAST_YEAR = 2025
# Older seasons: WGFD took its pre-2020 reports offline. pipeline/wy_history.py parses copies saved by the Internet
# Archive (Wayback Machine) into this seed file, read here for every year REPORTS doesn't cover.
HISTORY = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "seed", "wy_history.json")
BBOX = (-111.1, 40.95, -104.0, 45.05)
ELK_REGIONS = {"Eastern": "E", "Southern": "S", "Western": "W"}

ELK_CONFIG = {
    "name": "Wyoming",
    "state": "wyoming",
    "species": {"key": "elk", "name": "Elk"},
    "title": "Wyoming Elk Planner",
    "unitWord": "Area", "unitsWord": "Areas",
    "zoneWord": "NR region", "zonesWord": "NR regions",
    "methodWord": "Hunters",
    "weapons": [
        {"key": "all", "label": "Everyone", "name": "all hunters"},
        {"key": "res", "label": "Residents", "name": "resident hunters"},
        {"key": "nr", "label": "Nonresidents", "name": "nonresident hunters"},
    ],
    "firstYear": 2020, "lastYear": LAST_YEAR,
    "tagMode": "none",
    "tags": "Residents buy OTC general · nonresidents draw",
    "pubDefault": 0,
    "defaultSel": "7",
    "intro": ("Wyoming reports elk harvest by hunt area for every license type and weapon together, and splits it by "
              "residents and nonresidents rather than by weapon, so pick who you're planning for above. Residents buy a "
              "general elk license OTC, valid in the general-season areas; nonresidents draw for a general license in one "
              "of three regions or for a limited quota license in one area. Limited quota areas have no general season: "
              "check the draw view and WGFD's regulations for each area."),
    "zoneCaption": "Nonresident general elk licenses are drawn for one of three regions. Figures here pool every area in the region for the hunters picked.",
    "notes": [
        ["Success", "is elk taken ÷ active hunters, summed over the window's years. WGFD counts every license that hunted the area, general and limited quota, archery and rifle together."],
        ["Residents and nonresidents", "are WGFD's own split of its harvest estimates. Everyone is WGFD's area total."],
        ["Spikes", "is spikes as a share of all bulls taken (branch-antlered bulls plus spikes). WGFD doesn't report antler points, so there's no 6-point share for Wyoming."],
        ["Days per elk", "is hunter days ÷ elk taken. Lower is better."],
        ["Public land", "is the share of each area that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer. Walk-in and Hunter Management Areas (private land open through WGFD) aren't counted, and some public parcels have no legal access. Wilderness needs a guide for nonresidents."],
        ["Year-to-year swings are noise, not bad data.", "WGFD's figures are estimates from its mail and online survey of license holders. Lean on the multi-year windows."],
        ["Gaps", "WGFD posts the last few years' reports online; this planner starts at 2020. Hunt areas that changed or were retired since then only show the years that match today's boundaries."],
    ],
    "sources": "WGFD elk harvest reports by hunt area, 2020–2025; WGFD elk hunt areas; Esri USA Federal Lands.",
    "foot": "Check current WGFD regulations before you apply or hunt.",
}

DEER_CONFIG = copy.deepcopy(ELK_CONFIG)
DEER_CONFIG.update({
    "species": {"key": "deer", "name": "Deer", "singular": "deer", "plural": "deer", "male": "buck", "males": "bucks",
                "females": "does", "trophy": "4+", "trophyPts": "4 or more points"},
    "title": "Wyoming Deer Planner",
    "defaultSel": "1",
    "firstYear": 2021,
    "extraCols": [{"f": "whitetail", "t": "Whitetail share", "src": "whitetailPct"}],
    "intro": ("Wyoming reports mule deer and white-tailed deer harvest by hunt area in separate tables. This planner's "
              "hunters, success and days are mule deer figures; the whitetail share shows how much of each area's deer "
              "harvest is whitetails. Residents buy a general deer license OTC; nonresidents draw for a general license in "
              "one of WGFD's deer regions or for a limited quota license in one area. Check the regulations for each area."),
    "zoneCaption": "Nonresident general deer licenses are drawn by region (A to Y). Figures here pool every area in the region for the hunters picked.",
    "notes": [
        ["Success", "is mule deer taken ÷ active mule deer hunters, summed over the window's years, all license types and weapons together."],
        ["Whitetail share", "is white-tailed deer as a share of all deer taken in the area (mule deer plus whitetails). WGFD surveys whitetail hunting separately, and the same hunter can show up in both, so hunters aren't added up."],
        ["Residents and nonresidents", "are WGFD's own split of its harvest estimates. Everyone is WGFD's area total."],
        ["Days per deer", "is mule deer hunter days ÷ mule deer taken. Lower is better."],
        ["Public land", "is the share of each area that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer. Walk-in and Hunter Management Areas aren't counted, and some public parcels have no legal access."],
        ["Year-to-year swings are noise, not bad data.", "WGFD's figures are estimates from its survey of license holders. Lean on the multi-year windows."],
        ["Gaps", "This planner starts at 2021, the oldest deer report WGFD has online. The 2026 deer hunt areas are used for the map; areas that changed since then only show matching years."],
    ],
    "sources": "WGFD mule deer and white-tailed deer harvest reports by hunt area, 2021–2025; WGFD 2026 deer hunt areas; Esri USA Federal Lands.",
})


def fetch_pdf(sp, year):
    path = os.path.join(CACHE, "wy", f"harvest_{sp}_{year}.pdf")
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        req = urllib.request.Request(MEDIA.format(REPORTS[sp][year]), headers={"User-Agent": "elk-planner data build"})
        with urllib.request.urlopen(req, timeout=300) as r:
            data = r.read()
        if not data.startswith(b"%PDF"):
            raise RuntimeError(f"WGFD {sp} {year} report is not a PDF")
        with open(path, "wb") as f:
            f.write(data)
    return path


def undouble(line):
    """Bold headings in some old reports come out with every letter twice ("EELLKK", "22001100")."""
    toks = line.split()
    if toks and all(len(t) % 2 == 0 and all(t[i] == t[i + 1] for i in range(0, len(t), 2)) for t in toks) and any(len(t) > 2 for t in toks):
        return " ".join(t[::2] for t in toks)
    return line


def pdf_lines(path):
    import pdfplumber
    out = []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            out += [undouble(x) for x in (page.extract_text() or "").split("\n")]
    return out


NUM = re.compile(r"^-?[\d,]+(\.\d+)?%?$|^-$")
AREA = re.compile(r"^(\d{1,3})\s*([A-Za-z][A-Za-z .'/&-]*)$")
TOTALS = {"Total": "all", "Pooled Total": "all", "Resident": "res", "Pooled Resident": "res",
          "Nonresident": "nr", "Pooled Nonresident": "nr"}
GENERAL = {"General", "GEN", "Gen"}
TYPED = {"", "Full", "Reduced", "Limited", "D/F Type", "Type", "Special", "Full Type", "Reduced Type", "Limited Type"}
OFF = ("HERD", "METHOD", "WEAPON", "SURVEYEFFORT", "SURVEY EFFORT", "RESPONSE", "CONFIDENCE", "TEN-YEAR", "TENYEAR",
       "STATEWIDE", "NONRESIDENTGENERAL", "NONRESIDENT GENERAL", "GENERAL REGION", "GENERALREGION")


def num(x):
    x = x.replace(",", "").rstrip("%")
    if x in ("-", ""):
        return None
    return float(x)


SPECIES_HEAD = re.compile(r"^(ELK|MULE DEER|WHITE-TAILED DEER|ANTELOPE|PRONGHORN|MOOSE|BIGHORN SHEEP|MOUNTAIN GOAT|BISON|WILD BISON|"
                          r"BLACK BEAR|MOUNTAIN LION|GRAY WOLF|GRIZZLY BEAR)\b")
SPECIES_TAB = {"ELK": "elk", "MULE DEER": "md", "WHITE-TAILED DEER": "wt"}


def parse(path, sp, full=False):
    """Rows from one report's hunt-area tables: {"tab": "md"|"wt"|"elk", "area", "name", "kind": all|res|nr|gen|type,
    "type", "act", "harv": [..., total], "days"}. full: a report with every species (WGFD's "Annual Report of Big and
    Trophy Game Harvest" to 2014), where the species comes from each table's heading."""
    ncol = 5 if sp == "elk" else 4     # bull spike cow calf total | buck doe fawn total
    base = 1 + ncol + 3                 # active, harvest columns, then days, success, days/harvest (order varies)
    lines = pdf_lines(path)
    tab = "elk" if sp == "elk" and not full else None
    on, area, name, out = False, None, None, []
    for raw in lines:
        line = raw.strip()
        ns = line.replace(" ", "").upper()
        if not line or ". . ." in line or "...." in line:
            continue
        hm = SPECIES_HEAD.match(line) if line.isupper() else None
        if hm and full:
            tab = SPECIES_TAB.get(hm.group(1), "other")
            if sp == "elk" and tab in ("md", "wt") or sp == "deer" and tab == "elk":
                tab = "other"
        elif sp == "deer":
            if "TOTALDEER" in ns:
                tab = "total"
            elif "MULEDEER" in ns:
                tab = "md"
            elif "WHITE-TAILED" in ns or "WHITETAILED" in ns:
                tab = "wt"
        if "HUNTINGPRESSURE" in ns or "HARVESTSTATISTICSBYHUNTAREA" in ns or "BYHUNTB" in ns:
            on = True
        if any(w.replace(" ", "") in ns for w in OFF):
            on, area = False, None
        if not on or tab not in (("elk",) if sp == "elk" else ("md", "wt")):
            continue
        m = AREA.match(line)
        if m and not NUM.match(line.split()[-1]):
            area, name = m.group(1), m.group(2).strip()
            continue
        if area is None:
            continue
        t = line.split()
        while t and t[0].startswith("("):          # cross-area list, e.g. "(12, 15, 110)"
            while t and ")" not in t[0]:
                t.pop(0)
            if t:
                t.pop(0)
        k = len(t)
        while k > 0 and NUM.match(t[k - 1]):
            k -= 1
        label, nums = " ".join(t[:k]), t[k:]
        typ = None
        if label in TOTALS:
            kind = TOTALS[label]
        elif label in GENERAL:
            kind = "gen"
        elif label in TYPED and nums and re.fullmatch(r"\d", nums[0]):
            kind, typ, nums = "type", int(nums[0]), nums[1:]
        else:
            continue
        pc = [i for i, x in enumerate(nums) if x.endswith("%")]
        if pc:   # older layout: active, harvest..., success%, days/harvest (blank when none taken), days, sold
            if pc[0] != 1 + ncol:
                continue
            harv = [num(x) or 0 for x in nums[1:1 + ncol]]
            after = nums[pc[0] + 1:]
            if harv[-1] == 0 and len(after) in (1, 2) and not (len(after) == 2 and "." in after[0]):
                after = [None] + after
            if len(after) not in (2, 3):
                continue
            days = num(after[1])
        else:    # 2025 on: active, harvest..., days, success, days/harvest, sold
            if len(nums) - base not in (0, 1):
                continue
            harv = [num(x) or 0 for x in nums[1:1 + ncol]]
            days = num(nums[1 + ncol])
        act = num(nums[0])
        if act is None:
            continue
        out.append({"tab": tab, "area": area, "name": name, "kind": kind, "type": typ, "act": act, "harv": harv, "days": days})
    return out


def statewide(path, sp, full=False):
    """{res|nr|all: (active hunters, harvest)} from the report's statewide table (mule deer for deer)."""
    ncol = 5 if sp == "elk" else 4
    labels = {"Resident": "res", "RESIDENT": "res", "Nonresident": "nr", "NONRESIDENT": "nr", "Total": "all", "TOTAL": "all", "STATE TOTAL": "all"}
    out, tab, on = {}, "elk" if sp == "elk" and not full else None, False
    lines = pdf_lines(path)
    for raw in (lines if full else lines[:400]):
        line = raw.strip()
        ns = line.replace(" ", "").upper()
        if ". . ." in line:
            continue
        hm = SPECIES_HEAD.match(line) if full and line.isupper() else None
        if hm:
            tab = SPECIES_TAB.get(hm.group(1), "other")
        elif sp == "deer" and "TOTALDEER" in ns:
            tab = "total"
        elif sp == "deer" and "MULEDEER" in ns:
            tab = "md"
        elif sp == "deer" and ("WHITE-TAILED" in ns or "WHITETAILED" in ns):
            tab = "wt"
        if "STATEWIDE" in ns and "TEN" not in ns:
            on = True
        elif "TEN-YEAR" in ns or "TENYEAR" in ns or "HUNTAREA" in ns:
            on = False
        if not on or tab != ("elk" if sp == "elk" else "md"):
            continue
        t = line.split()
        k = len(t)
        while k > 0 and NUM.match(t[k - 1]):
            k -= 1
        lab, nums = " ".join(t[:k]), t[k:]
        if lab in labels and len(nums) >= 2 + ncol + 2 and labels[lab] not in out:
            out[labels[lab]] = (num(nums[1]), num(nums[1 + ncol]))
        if len(out) == 3:
            break
    return out


HIST_KEYS = ("tab", "area", "name", "kind", "type", "act", "harv", "days")
REPORT_FIRST = {sp: min(ys) for sp, ys in REPORTS.items()}


def same_name(a, b):
    import difflib
    a, b = re.sub(r"[^a-z]", "", (a or "").lower()), re.sub(r"[^a-z]", "", (b or "").lower())
    return bool(a) and (a == b or sorted(a) == sorted(b) or difflib.SequenceMatcher(None, a, b).ratio() >= 0.85)


def shared(sp):
    url = LAYERS[sp]
    fields = "HUNTAREA,HUNTNAME,Region" + (",HERDNAME" if sp == "elk" else ",MD_HERDNAM")
    coarse = cached(f"wy_{sp}_map", lambda: arcgis_query(url, out_fields=fields, f="geojson", outSR=4326, maxAllowableOffset=0.003, geometryPrecision=4))
    fine = cached(f"wy_{sp}_fine", lambda: arcgis_query(url, out_fields="HUNTAREA", f="geojson", outSR=4326, maxAllowableOffset=0.0005, geometryPrecision=5))
    fed = cached("wy_federal", lambda: federal_lands(BBOX))
    from shapely.geometry import mapping, shape
    from shapely.ops import unary_union
    by, props = collections.defaultdict(list), {}
    for f in coarse:
        u = str(int(f["properties"]["HUNTAREA"]))
        by[u].append(f)
        props[u] = f["properties"]
    feats = []
    for u, fs in sorted(by.items(), key=lambda x: int(x[0])):
        g = d3_geometry(mapping(unary_union([shape(f["geometry"]) for f in fs if f.get("geometry")])))
        if g:
            feats.append({"type": "Feature", "properties": {"unit": u}, "geometry": g})
    fine_feats = [{"type": "Feature", "properties": {"unit": str(int(f["properties"]["HUNTAREA"]))}, "geometry": f["geometry"]}
                  for f in fine if f.get("geometry")]
    merged = collections.defaultdict(list)
    for f in fine_feats:
        merged[f["properties"]["unit"]].append(shape(f["geometry"]))
    fine_feats = [{"type": "Feature", "properties": {"unit": u}, "geometry": mapping(unary_union(gs))} for u, gs in merged.items()]
    pub = {p["unit"]: p for p in public_shares(fine_feats, fed)}
    return {"geo": {"type": "FeatureCollection", "features": feats}, "pub": pub, "props": props}


def build_species(sp):
    cfg = copy.deepcopy(ELK_CONFIG if sp == "elk" else DEER_CONFIG)
    print("Wyoming", sp)
    S = shared(sp)
    current = {f["properties"]["unit"] for f in S["geo"]["features"]}
    rows, sw, types = [], [], []
    hist = {}
    if os.path.exists(HISTORY):
        with open(HISTORY) as f:
            hist = {int(y): v for y, v in json.load(f).get(sp, {}).items() if int(y) not in REPORTS[sp]}
    names = {u: (S["props"].get(u, {}).get("HUNTNAME") or "") for u in current}
    renamed = collections.Counter()
    for year in sorted(set(REPORTS[sp]) | set(hist)):
        if year in hist:
            recs = [dict(zip(HIST_KEYS, r)) for r in hist[year]["recs"]]
            st = {k: tuple(v) for k, v in hist[year]["statewide"].items()}
        else:
            path = fetch_pdf(sp, year)
            recs = parse(path, sp)
            st = statewide(path, sp)
        # Hunt areas get renumbered, merged and renamed over the years: keep a year's row for an area only when
        # the report gives it today's name (allowing for spelling fixes like Wigins/Wiggins Fork).
        ok = {}
        for r in recs:
            a = r["area"]
            if a not in ok:
                ok[a] = a in names and same_name(r["name"], names[a])
                if not ok[a] and a in names:
                    renamed[a] += 1
        recs = [r for r in recs if ok.get(r["area"])]
        main = "elk" if sp == "elk" else "md"
        wt = {(r["area"], r["kind"]): r["harv"][-1] for r in recs if r["tab"] == "wt" and r["kind"] in ("all", "res", "nr")}
        n = 0
        seen = set()
        for r in recs:
            if r["tab"] != main:
                if r["kind"] in ("type", "gen") and r["tab"] == "wt":
                    types.append({"year": year, "tab": "wt", **{k: r[k] for k in ("area", "kind", "type", "act", "harv")}})
                continue
            if r["kind"] in ("type", "gen"):
                types.append({"year": year, "tab": main, **{k: r[k] for k in ("area", "kind", "type", "act", "harv")}})
                continue
            key = (r["area"], r["kind"])
            if key in seen or r["area"] not in current or r["act"] <= 0:
                continue
            seen.add(key)
            h = r["harv"]
            if sp == "elk":
                males, spike = h[0] + h[1], h[1]
                spk = round(100 * spike / males, 1) if males else None
            else:
                males, spk = h[0], None
            row = harvest_row(r["kind"], r["area"], year, h[-1], r["act"], males, spk, None, r["days"])
            if sp == "deer":
                w = wt.get(key)
                row.append(round(100 * w / (w + h[-1]), 1) if w is not None and (w + h[-1]) else None)
            rows.append(row)
            n += 1
        for m, (hunters, harvest) in st.items():
            if hunters and harvest is not None:
                sw.append({"method": m, "year": year, "harvest": int(harvest), "hunters": int(hunters)})
        print(f"  {year}: {n} area rows, statewide {sorted(st)}")
    if renamed:
        print(f"  left out older years for {len(renamed)} areas whose name (and likely boundary) changed: {sorted(renamed, key=int)}")
    years = sorted({r[2] for r in rows})
    cfg["firstYear"], cfg["lastYear"] = years[0], years[-1]
    gaps = [y for y in range(years[0], years[-1] + 1) if y not in years]
    for n in cfg["notes"]:
        if n[0] == "Gaps":
            n[1] = (f"WGFD keeps only recent reports online; {years[0]}–{REPORT_FIRST[sp] - 1} come from copies of its older reports saved by the Internet Archive"
                    + (f", and {', '.join(map(str, gaps))} {'is' if len(gaps) == 1 else 'are'} missing there" if gaps else "") + ". "
                    "Hunt areas have been renumbered, merged and renamed over the years: an area's older seasons are only used while "
                    "WGFD's report gives it today's name, so some areas start later than others.")
    cfg["sources"] = re.sub(r"\d{4}–\d{4}", f"{years[0]}–{years[-1]}", cfg["sources"], count=1)
    rows.sort(key=lambda r: (r[2], r[0], int(r[1])))
    units, zones = [], collections.defaultdict(list)
    for u in sorted(current, key=int):
        p = S["props"].get(u, {})
        reg = (p.get("Region") or "").strip()
        z = ("Region " + ELK_REGIONS.get(reg, reg)) if reg else ""
        pub = S["pub"].get(u, {})
        units.append({"unit": u, "name": (p.get("HUNTNAME") or "").strip(), "zone": z,
                      "herd": (p.get("HERDNAME") or p.get("MD_HERDNAM") or "").strip(),
                      "publicShare": pub.get("publicShare"), "areaKm2": pub.get("areaKm2"),
                      "regsUrl": "https://wgfd.wyo.gov/hunting-trapping/hunt-planner",
                      "mapUrl": f"https://wgfapps.wyo.gov/GISFLS/Hunt_Planner/{'Elk' if sp == 'elk' else 'Deer'}_Area_{u}.pdf"})
        zones[z].append(u)
    zl = [{"zone": z, "num": i + 1, "units": us} for i, (z, us) in enumerate(sorted(zones.items())) if z]
    with open(os.path.join(CACHE, f"wy_{sp}_types.json"), "w") as f:
        json.dump(types, f)
    return write_state("wy-" + sp, cfg, rows, units, zl, S["geo"], statewide=sorted(sw, key=lambda s: (s["method"], s["year"])),
                       extra_cols=["whitetailPct"] if sp == "deer" else None)


def build():
    build_species("elk")
    build_species("deer")


if __name__ == "__main__":
    build()
