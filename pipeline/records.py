"""Record-book counties laid over each planner's units.

Boone and Crockett and Pope and Young keep their county-level records in paid searches, so this uses
only published figures: the B&C Top 125 counties, kept by hand in RECORD_COUNTIES, and for Montana the
state's own record book (FWP), which takes in every B&C and P&Y entry from Montana with its county. To add counties (for example counts you
pull from B&C's County Search for your own use), add rows and rerun; check the clubs' terms before
publishing figures from their paid tools.

Writes site/data/records-<st>.json:  {sources, units: {unit: [{county, species, category, entries, rank, note}]}}
A unit is listed under a county when the county covers at least 10% of the unit or 100 km² of it.
"""
import datetime
import json
import os

import pyproj
from shapely import make_valid
from shapely.geometry import shape
from shapely.ops import transform

from common import SITE_DATA, arcgis_query, cached, planner_files

COUNTIES = ("https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/"
            "USA_Census_Counties/FeatureServer/0/query")
B_AND_C_125 = "https://boone-crockett.org/top-125-trophy-counties"
# species: the planner species key the county applies to ("deer" planners take every deer category).
RECORD_COUNTIES = [
    {"state": "WA", "county": "Clallam", "species": "elk", "category": "Roosevelt's elk", "entries": 29, "rank": 106,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "WA", "county": "Lewis", "species": "deer", "category": "typical Columbia blacktail deer", "entries": 48, "rank": 41,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "WA", "county": "Pierce", "species": "deer", "category": "typical Columbia blacktail deer", "entries": 34, "rank": 80,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "OR", "county": "Jackson", "species": "deer", "category": "typical Columbia blacktail deer", "entries": 93, "rank": 19,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "OR", "county": "Clackamas", "species": "deer", "category": "typical Columbia blacktail deer", "entries": 70, "rank": 27,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "OR", "county": "Clatsop", "species": "elk", "category": "Roosevelt's elk", "entries": 43, "rank": 55,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "OR", "county": "Lane", "species": "deer", "category": "typical Columbia blacktail deer", "entries": 41, "rank": 58,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "OR", "county": "Linn", "species": "deer", "category": "typical Columbia blacktail deer", "entries": 41, "rank": 59,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "OR", "county": "Columbia", "species": "elk", "category": "Roosevelt's elk", "entries": 31, "rank": 94,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
    {"state": "OR", "county": "Marion", "species": "deer", "category": "typical Columbia blacktail deer", "entries": 31, "rank": 95,
     "note": "Boone and Crockett Top 125 trophy counties (2012, all-time entries)", "url": B_AND_C_125},
]


# ---------- Montana: FWP's state record book, which takes in every B&C and P&Y entry from Montana ----------
MT_TROPHY = "https://myfwp.mt.gov/fwpPub/reports/"
MT_TROPHY_PAGE = "https://fwp.mt.gov/hunt/biggamerecords"
MT_SPECIES = {"elk": [("elk", "1000470"), ("elk", "1000469")],
              "deer": [("mule deer", "1000473"), ("mule deer", "1000472"), ("whitetail deer", "1000479"), ("whitetail deer", "1000478")]}
MT_TOP = 10   # flag a county that is among Montana's top 10 for a club and category
RECENT = 2000


def mt_trophy_rows(book, spc):
    """[(score, location, year)] from FWP's trophy records search for one club (BC or PY) and species id."""
    import http.cookiejar
    import re as _re
    import urllib.parse
    import urllib.request

    def fetch():
        jar = http.cookiejar.CookieJar()
        op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        op.addheaders = [("User-Agent", "elk-planner data build")]
        op.open(MT_TROPHY + "trophyRecordsSearch", timeout=120).read()
        body = urllib.parse.urlencode({"tsBookTypeCode": book, "tsSpcId": spc}).encode()
        html = op.open(MT_TROPHY + "trophySearchResults", data=body, timeout=300).read().decode("utf-8", "ignore")
        out = []
        for tr in _re.findall(r"<tr[^>]*>(.*?)</tr>", html, _re.S):
            cells = [_re.sub(r"<[^>]+>|&nbsp;|\s+", " ", c).strip() for c in _re.findall(r"<td[^>]*>(.*?)</td>", tr, _re.S)]
            if len(cells) >= 3 and _re.match(r"^\d{2,3}( \d/\d+)?$", cells[0]):
                y = int(cells[2]) if cells[2].isdigit() else None
                out.append([cells[0], cells[1], y])
        if not out:
            raise RuntimeError(f"no {book} {spc} records")
        return out
    return cached(f"mt_trophy_{book}_{spc}", fetch)


def mt_county_counts(county_names):
    """{(species key, category, club): {county: [all-time entries, entries since RECENT]}}, plus the share of entries placed."""
    import re as _re
    canon = {n.lower().replace(" and ", " & ").replace(".", ""): n for n in county_names}
    counts, placed, total = {}, 0, 0
    for sp, items in MT_SPECIES.items():
        for cat, spc in items:
            for book in ("BC", "PY"):
                c = counts.setdefault((sp, cat, book), {})
                for score, loc, year in mt_trophy_rows(book, spc):
                    total += 1
                    k = _re.sub(r"\b(co|cnty|county)\b\.?", "", loc.lower().replace(".", "")).replace(" and ", " & ")
                    k = _re.sub(r"[^a-z& ]", " ", k)
                    k = _re.sub(r"\s+", " ", k).strip()
                    name = canon.get(k)
                    if not name:
                        continue
                    placed += 1
                    x = c.setdefault(name, [0, 0])
                    x[0] += 1
                    if year and year >= RECENT:
                        x[1] += 1
    return counts, placed / total if total else 0


def mt_rows(county_names):
    counts, placed = mt_county_counts(county_names)
    print(f"  FWP trophy records: {placed:.0%} of entries name a Montana county")
    ranks = {}
    for key, c in counts.items():
        for i, (name, (n, r)) in enumerate(sorted(c.items(), key=lambda kv: -kv[1][0])):
            ranks[key + (name,)] = (i + 1, n, r)
    rows = {}
    for (sp, cat, book), c in counts.items():
        for name in c:
            rk, n, r = ranks[(sp, cat, book, name)]
            if rk > MT_TOP:
                continue
            row = rows.setdefault((sp, cat, name), {"state": "MT", "county": name, "species": sp, "category": cat,
                                                     "note": "Montana FWP trophy records (every Boone and Crockett and Pope and Young entry from Montana)",
                                                     "url": MT_TROPHY_PAGE})
            for b in ("BC", "PY"):
                if (sp, cat, b, name) in ranks:
                    k2, n2, r2 = ranks[(sp, cat, b, name)]
                    row[b.lower()] = {"n": n2, "recent": r2, "rank": k2}
    return list(rows.values())


def build(codes=None):
    print("Record-book counties")
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    by_state = {}
    for p in planner_files():
        st = os.path.basename(p)[:2]
        if codes and st not in codes:
            continue
        with open(p) as f:
            d = json.load(f)
        by_state.setdefault(st, {})[d["config"]["species"]["key"]] = d
    for st, datas in by_state.items():
        rows = [r for r in RECORD_COUNTIES if r["state"].lower() == st]
        out = {}
        try:
            if st == "mt":
                allc = cached("mt_county_names", lambda: [f["NAME"].removesuffix(" County") for f in arcgis_query(
                    COUNTIES, where="STATE_ABBR='MT'", out_fields="NAME")])
                rows = rows + mt_rows(allc)
            if rows:
                names = ",".join(sorted({"'%s County'" % r["county"].replace("'", "''") for r in rows}))
                counties = cached(f"{st}_record_counties_" + "_".join(sorted({r["county"] for r in rows}))[:150], lambda: arcgis_query(
                    COUNTIES, where=f"STATE_ABBR='{st.upper()}' AND NAME IN ({names})", out_fields="NAME",
                    f="geojson", outSR=4326, maxAllowableOffset=0.001))
                cg = {f["properties"]["NAME"].removesuffix(" County"): make_valid(transform(to_m, shape(f["geometry"]))).buffer(0) for f in counties}
                for sp, d in datas.items():
                    units = [(f["properties"]["unit"], make_valid(transform(to_m, shape(f["geometry"]))).buffer(0)) for f in d["geo"]["features"]]
                    for r in rows:
                        if r["species"] != sp or r["county"] not in cg:
                            continue
                        g = cg[r["county"]]
                        for u, ug in units:
                            if not ug.intersects(g):
                                continue
                            a = ug.intersection(g).area
                            if a >= 0.1 * ug.area or a >= 100e6:
                                out.setdefault(sp, {}).setdefault(u, []).append({k: r[k] for k in ("county", "category", "entries", "rank", "note", "url", "bc", "py") if k in r}
                                                                               | {"share": round(a / ug.area, 3)})
            res = {"built": datetime.date.today().isoformat(),
                   "sources": sorted({r["note"] for r in rows}), "species": out}
            path = os.path.join(SITE_DATA, f"records-{st}.json")
            with open(path, "w") as f:
                json.dump(res, f, separators=(",", ":"))
            print(f"  wrote site/data/records-{st}.json:", {sp: len(u) for sp, u in out.items()})
        except Exception as e:
            print(f"  WARNING: {st} record counties not rebuilt, keeping the existing file:", e)


if __name__ == "__main__":
    import sys
    build(sys.argv[1:] or None)
