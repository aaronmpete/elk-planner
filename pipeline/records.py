"""Record-book counties laid over each planner's units.

Boone and Crockett and Pope and Young keep their county-level records in paid searches, so this uses
only published figures, kept by hand in RECORD_COUNTIES. To add counties (for example counts you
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
            if rows:
                names = ",".join("'%s County'" % r["county"].replace("'", "''") for r in rows)
                counties = cached(f"{st}_record_counties_" + "_".join(sorted(r["county"] for r in rows)), lambda: arcgis_query(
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
                                out.setdefault(sp, {}).setdefault(u, []).append({k: r[k] for k in ("county", "category", "entries", "rank", "note", "url")}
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
