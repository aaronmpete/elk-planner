"""Montana: FWP harvest estimates by hunting district (elk and deer, 2004 on) and the deer/elk/lion
hunting district boundaries.

Harvest: MyFWP's Harvest Estimates download (myfwp.mt.gov), one CSV per species for every district and
year, split by residents and nonresidents. FWP doesn't split hunters by weapon, so the Montana planners
switch between residents, nonresidents and everyone instead.
Boundaries: FWP's huntingDistricts map service (fwp-gis.mt.gov), "Deer Elk Lion Hunting Districts".
"""
import collections
import copy
import csv
import io
import re
import urllib.parse
import urllib.request

from common import (arcgis_query, cached, d3_geometry, federal_lands, harvest_row, public_shares,
                    write_state)

MYFWP = "https://myfwp.mt.gov/fwpPub"
DISTRICTS = "https://fwp-gis.mt.gov/arcgis/rest/services/admbnd/huntingDistricts/MapServer/11/query"
FIRST_YEAR = 2004
LAST_YEAR = 2025          # last license year with harvest estimates (bump when FWP posts the next)
RES = {"SUM": "all", "R": "res", "N": "nr"}
REGIONS = {"1": "R1 Kalispell", "2": "R2 Missoula", "3": "R3 Bozeman", "4": "R4 Great Falls",
           "5": "R5 Billings", "6": "R6 Glasgow", "7": "R7 Miles City"}

ELK_CONFIG = {
    "name": "Montana",
    "state": "montana",
    "species": {"key": "elk", "name": "Elk"},
    "title": "Montana Elk Planner",
    "unitWord": "HD", "unitsWord": "HDs",
    "zoneWord": "region", "zonesWord": "regions",
    "methodWord": "Hunters",
    "weapons": [
        {"key": "all", "label": "Everyone", "name": "all hunters"},
        {"key": "res", "label": "Residents", "name": "resident hunters"},
        {"key": "nr", "label": "Nonresidents", "name": "nonresident hunters"},
    ],
    "firstYear": FIRST_YEAR, "lastYear": LAST_YEAR,
    "tagMode": "none",
    "tags": "Residents buy over the counter · nonresidents draw",
    "pubDefault": 0,
    "defaultSel": "313",
    "intro": ("Montana reports elk harvest by hunting district (HD) for all weapons together, and splits it by residents and "
              "nonresidents rather than by weapon, so pick who you're planning for above. Residents buy a general elk license "
              "over the counter; nonresidents draw for a general elk or big game combination license. Many HDs also have "
              "permit-only bull or antlerless seasons, and those hunters are included here: check the regulations for each HD."),
    "zoneCaption": "FWP manages HDs in seven regions. Figures here pool every HD in the region for the hunters picked.",
    "notes": [
        ["Success", "is elk taken ÷ hunters, summed over the window's years. FWP counts every elk license that hunted the HD, general and permit, archery and rifle together."],
        ["Residents and nonresidents", "are FWP's own split of its harvest estimates. Everyone adds them up."],
        ["Bulls 6+ pts and Spikes", "are shares of bulls taken, weighted by the bulls taken each year, and are left blank where fewer than 10 bulls were counted in the window."],
        ["Days per elk", "is hunter days ÷ elk taken. Lower is better."],
        ["Public land", "is the share of each HD that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer. Block Management areas (private land open through FWP) aren't counted, and some public parcels have no legal access."],
        ["Year-to-year swings are noise, not bad data.", "FWP's figures are estimates from its phone survey of license holders. Lean on the 5- and 10-year windows."],
        ["Gaps", "Some HD boundaries have changed over the years, so older years may not match today's HDs exactly. FWP's harvest tables start in 2004."],
    ],
    "sources": "Montana FWP harvest estimates by hunting district, 2004–2025 (MyFWP); FWP deer, elk and lion hunting districts; Esri USA Federal Lands.",
    "foot": "Check current FWP regulations before you apply or hunt.",
}

DEER_CONFIG = copy.deepcopy(ELK_CONFIG)
DEER_CONFIG.update({
    "species": {"key": "deer", "name": "Deer", "singular": "deer", "plural": "deer", "male": "buck", "males": "bucks",
                "females": "does", "trophy": "4+", "trophyPts": "4 or more points"},
    "title": "Montana Deer Planner",
    "defaultSel": "270",
    "extraCols": [{"f": "whitetail", "t": "Whitetail share", "src": "whitetailPct"}],
    "intro": ("Montana reports deer harvest by hunting district (HD) for all weapons together, mule deer and whitetail "
              "combined with each HD's whitetail share, and splits it by residents and nonresidents rather than by weapon. "
              "Residents buy a general deer license over the counter; nonresidents draw for a general deer or combination "
              "license. Many HDs have mule deer buck permits or whitetail-only portions: check the regulations for each HD."),
    "notes": [
        ["Success", "is deer taken ÷ hunters, summed over the window's years, all weapons and licenses together."],
        ["Whitetail share", "is the share of deer taken that were white-tailed deer. The rest are mule deer."],
        ["Bucks 4+ pts", "is the share of bucks taken with 4 or more points on a side, as FWP reports it, weighted by the bucks taken each year, and left blank where fewer than 10 bucks were counted."],
        ["Residents and nonresidents", "are FWP's own split of its harvest estimates. Everyone adds them up."],
        ["Days per deer", "is hunter days ÷ deer taken. Lower is better."],
        ["Public land", "is the share of each HD that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer. Block Management areas (private land open through FWP) aren't counted, and some public parcels have no legal access."],
        ["Year-to-year swings are noise, not bad data.", "FWP's figures are estimates from its phone survey of license holders. Lean on the 5- and 10-year windows."],
    ],
    "sources": "Montana FWP harvest estimates by hunting district, 2004–2025 (MyFWP); FWP deer, elk and lion hunting districts; Esri USA Federal Lands.",
})


def harvest_csv(survey):
    """MyFWP's harvest estimates for one species, every district and year, as dict rows."""
    def fetch():
        q = urllib.parse.urlencode({"fileType": "CSV", "fileName": "fwpHarvestEstimatesReport", "survey": survey,
                                    "startYr": FIRST_YEAR, "endYr": LAST_YEAR, "district": "ALL"})
        req = urllib.request.Request(f"{MYFWP}/downloadHarvReports.action?{q}", headers={"User-Agent": "elk-planner data build"})
        with urllib.request.urlopen(req, timeout=600) as r:
            text = r.read().decode("utf-8", "ignore")
        rows = list(csv.reader(io.StringIO(text)))
        head = [h.strip() for h in rows[0]]
        out = [dict(zip(head, [c.strip() for c in r])) for r in rows[1:] if len(r) == len(head)]
        if len(out) < 1000:
            raise RuntimeError(f"MyFWP returned only {len(out)} {survey} rows")
        return out
    return cached(f"mt_harvest_{survey}_{FIRST_YEAR}_{LAST_YEAR}", fetch)


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def is_hd(d):
    return bool(re.fullmatch(r"[1-7]\d\d", d))


def shared():
    hd = cached("mt_hd_map", lambda: arcgis_query(DISTRICTS, f="geojson", outSR=4326, maxAllowableOffset=0.003, geometryPrecision=4))
    fine = cached("mt_hd_fine", lambda: arcgis_query(DISTRICTS, f="geojson", outSR=4326, maxAllowableOffset=0.0005, geometryPrecision=5))
    key, name_key = "DISTRICT", None
    fed = cached("mt_federal", lambda: federal_lands((-116.1, 44.3, -104.0, 49.1)))
    by = collections.defaultdict(list)
    for f in hd:
        by[str(f["properties"][key]).strip()].append(f)
    feats = []
    for u, fs in sorted(by.items()):
        from shapely.geometry import mapping, shape
        from shapely.ops import unary_union
        g = d3_geometry(mapping(unary_union([shape(f["geometry"]) for f in fs if f.get("geometry")])))
        if g:
            feats.append({"type": "Feature", "properties": {"unit": u}, "geometry": g})
    fine_feats = [{"type": "Feature", "properties": {"unit": str(f["properties"][key]).strip()}, "geometry": f["geometry"]} for f in fine if f.get("geometry")]
    pub = {p["unit"]: p for p in public_shares(fine_feats, fed)}
    names = {}
    if name_key:
        for f in hd:
            n = str(f["properties"].get(name_key) or "").strip()
            if n and not is_hd(n):
                names[str(f["properties"][key]).strip()] = n
    links = {str(f["properties"][key]).strip(): {"deer": f["properties"].get("DEERWEBPAGE"), "elk": f["properties"].get("ELKWEBPAGE"),
                                                  "map": f["properties"].get("MAPLINK")} for f in hd}
    return {"geo": {"type": "FeatureCollection", "features": feats}, "pub": pub, "names": names, "links": links}


def build_species(sp, S):
    cfg = ELK_CONFIG if sp == "elk" else DEER_CONFIG
    print("Montana", sp)
    data = harvest_csv("EL" if sp == "elk" else "DE")
    rows, statewide = [], []
    wt = {}
    if sp == "deer":
        for r in data:
            if r.get("Deer Species") == "wt" and r["Residency"] in RES:
                wt[(r["Hunting District"], r["License Year"], r["Residency"])] = num(r["Total Harvest"]) or 0
        data = [r for r in data if r.get("Deer Species") == "all_deer"]
    for r in data:
        d, y, res = r["Hunting District"], int(r["License Year"]), r["Residency"]
        if res not in RES or y < FIRST_YEAR or y > LAST_YEAR:
            continue
        m = RES[res]
        H, N = num(r["Total Harvest"]), num(r["Hunters"])
        if H is None or N is None:
            continue
        if d == "State":
            statewide.append({"method": m, "year": y, "harvest": int(H), "hunters": int(N)})
            continue
        if not is_hd(d) or N <= 0:
            continue
        males = num(r["Bulls" if sp == "elk" else "Bucks"])
        top = num(r["6 or More Points" if sp == "elk" else "4 or More Points"])
        spike = num(r.get("Spike Bull Elk")) if sp == "elk" else None
        six = round(100 * top / males, 1) if males and top is not None else None
        spk = round(100 * spike / males, 1) if males and spike is not None else None
        row = harvest_row(m, d, y, H, N, None if males is None else int(males), spk, six, num(r["Days"]))
        if sp == "deer":
            w = wt.get((d, r["License Year"], res))
            row.append(round(100 * w / H, 1) if H and w is not None else None)
        rows.append(row)
    current = {f["properties"]["unit"] for f in S["geo"]["features"]}
    gone = sorted({r[1] for r in rows} - current, key=int)
    if gone:
        print(f"  note: {len(gone)} retired HDs with older harvest rows left out: {gone[:12]}")
    rows = [r for r in rows if r[1] in current]   # today's HDs only: retired ones have no boundary
    # FWP estimates hunters and days only in some years (alternating by species); those years have
    # harvest but zero hunters and are dropped above (N <= 0). The planner ends at the last year with hunters.
    years = sorted({r[2] for r in rows})
    missing = [y for y in range(FIRST_YEAR, LAST_YEAR + 1) if y not in years]
    cfg = copy.deepcopy(cfg)
    cfg["lastYear"] = years[-1]
    if missing:
        cfg["notes"].append(["Years without hunter counts", "FWP's harvest estimates give no hunter numbers for "
                             + ", ".join(map(str, missing)) + ", only animals taken, so success can't be worked out for those "
                             "seasons and they're left out. Averaging windows count back from " + str(years[-1]) + " over the seasons that have hunter numbers."])
    cfg["sources"] = cfg["sources"].replace("2004–2025", f"{FIRST_YEAR}–{years[-1]}")
    rows.sort(key=lambda r: (r[2], r[0], int(r[1])))
    have = {r[1] for r in rows}
    units, zones = [], collections.defaultdict(list)
    for u in sorted({f["properties"]["unit"] for f in S["geo"]["features"]} | have, key=int):
        z = REGIONS.get(u[0], "")
        p = S["pub"].get(u, {})
        lk = S["links"].get(u, {})
        units.append({"unit": u, "name": S["names"].get(u, ""), "zone": z, "publicShare": p.get("publicShare"), "areaKm2": p.get("areaKm2"),
                      "regsUrl": lk.get(sp), "mapUrl": lk.get("map")})
        zones[z].append(u)
    zl = [{"zone": z, "num": int(k), "units": zones[z]} for k, z in sorted(REGIONS.items()) if zones[z]]
    return write_state("mt-" + sp, cfg, rows, units, zl, S["geo"], statewide=sorted(statewide, key=lambda s: (s["method"], s["year"])),
                       extra_cols=["whitetailPct"] if sp == "deer" else None)


def build():
    S = shared()
    build_species("elk", S)
    build_species("deer", S)


if __name__ == "__main__":
    build()
