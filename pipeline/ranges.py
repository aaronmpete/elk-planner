"""Seasonal ranges: where each state's wildlife agency maps elk and deer range by season.

These are generalized outlines the agencies publish from collar studies, surveys and biologists' judgement
(no individual animals or dates). For every planner unit this works out the share of the unit that is
  - fall range (the agency's spring-summer-fall or summer range, where animals are during most hunts),
  - winter range (crucial winter range counted separately as well), and
  - yearlong range,
and writes the outlines, merged by class, for the unit map's "Seasonal range" layer.

Output: site/data/range-<state>-<species>.json (shares by unit) and range-<state>-<species>-map.json (outlines).
Keeps the last files for a state whose agency can't be reached.
"""
import datetime
import json
import os
import sys

import pyproj
from shapely import make_valid
from shapely.geometry import mapping, shape
from shapely.ops import transform, unary_union  # noqa: F401
import warnings
warnings.filterwarnings("ignore", category=DeprecationWarning)

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from common import SITE_DATA, arcgis_query, cached, planner_files  # noqa: E402
from land import PER_SPECIES, unit_shapes  # noqa: E402

WGFD = "https://services6.arcgis.com/cWzdqIyxbijuhPLw/ArcGIS/rest/services/{}/FeatureServer/0/query"
# WGFD seasonal range codes (Wyoming Chapter of The Wildlife Society definitions, 1990)
WY_CLASS = {"SSF": "fall", "WIN": "winter", "WYL": "winter", "SWR": "winter",
            "CRUWIN": "crucial", "CRUWYL": "crucial", "CRUSWR": "crucial", "YRL": "year"}
NAMES = {"fall": "Spring–fall range", "winter": "Winter range", "crucial": "Crucial winter range", "year": "Yearlong range",
         "dist": "General range", "conc": "Concentration area", "calving": "Calving area", "migr": "Migration area"}
ORDER = ("fall", "dist", "winter", "crucial", "year", "conc", "calving", "migr")
WA_PHS = "https://geodataservices.wdfw.wa.gov/arcgis/rest/services/PHSOnTheWeb/PHSOnTheWebPublic/MapServer/2/query"
WA_CLASS = {"Regular Concentration": "conc", "Breeding Area": "calving", "Migration": "migr"}
MT_FWP = "https://fwp-gis.mt.gov/arcgis/rest/services/wild/bigGameDistribution/MapServer/{}/query"
ODFW = "https://nrimp.dfw.state.or.us/arcgis/rest/services/Compass/ODFW_WinterRanges_DeerElk_EasternOR/MapServer/{}/query"


def wy(layer):
    def get():
        feats = cached("wy_range_" + layer, lambda: arcgis_query(WGFD.format(layer), out_fields="RANGE", f="geojson", outSR=4326,
                                                                  maxAllowableOffset=0.0005, geometryPrecision=5))
        return [(WY_CLASS.get((f["properties"] or {}).get("RANGE")), f["geometry"]) for f in feats]
    return get


def ags(name, url, layers):
    """Plain ArcGIS layers, one class each: [(class, layer id)]."""
    def get():
        out = []
        for cls, lid in layers:
            feats = cached(f"{name}_{lid}", lambda: arcgis_query(url.format(lid), out_fields="OBJECTID", f="geojson", outSR=4326,
                                                                 maxAllowableOffset=0.0005, geometryPrecision=5))
            out += [(cls, f["geometry"]) for f in feats]
        return out
    return get


def phs(name, where):
    """WDFW Priority Habitats and Species (public view) polygons for one species group."""
    def get():
        feats = cached(name, lambda: arcgis_query(WA_PHS, where=where, out_fields="PriorityArea_Desc", f="geojson", outSR=4326,
                                                  maxAllowableOffset=0.0005, geometryPrecision=5))
        return [(WA_CLASS.get((f["properties"] or {}).get("PriorityArea_Desc")), f["geometry"]) for f in feats]
    return get


WA_NOTE = ("WDFW maps where {sp} regularly concentrate (most of these are winter range; some are year-round herd areas), "
           "calving areas and migration areas, from field observations and studies. Many units have none mapped, which "
           "doesn't mean there are no {sp}.")
MT_NOTE = ("General range is where FWP finds {sp} predictably for part or all of the year; winter range is where they "
           "concentrate in winter, commonly December through April (it is also part of the general range).")
OR_NOTE = ("ODFW maps winter range, where {sp} normally are from December through April, for eastern Oregon only "
           "(east of the Cascade crest); western Oregon units show none.")

SOURCES = {
    "wy-elk": {"get": wy("Elk_Seasonal_Range"), "agency": "Wyoming Game and Fish Department", "short": "WGFD",
               "source": "WGFD elk seasonal ranges (2016)",
               "note": "Spring–fall range is used from spring through fall; winter and crucial winter range carry the herd through winter; yearlong range is used all year."},
    "wy-deer": {"get": wy("MuleDeerSeasonalRange"), "agency": "Wyoming Game and Fish Department", "short": "WGFD",
                "source": "WGFD mule deer seasonal ranges",
                "note": "Spring–fall range is used from spring through fall; winter and crucial winter range carry the herd through winter; yearlong range is used all year."},
    "mt-elk": {"get": ags("mt_range_elk", MT_FWP, [("winter", 11), ("dist", 12)]), "agency": "Montana Fish, Wildlife & Parks", "short": "FWP",
               "source": "FWP elk distribution and winter range", "note": MT_NOTE.format(sp="elk")},
    "mt-deer": {"get": ags("mt_range_md", MT_FWP, [("winter", 21), ("dist", 22)]), "agency": "Montana Fish, Wildlife & Parks", "short": "FWP",
                "source": "FWP mule deer distribution and winter range", "note": MT_NOTE.format(sp="mule deer")},
    "wa-elk": {"get": phs("wa_range_elk", "Occurrence_Name like '%elk%'"), "agency": "Washington Department of Fish and Wildlife", "short": "WDFW",
               "source": "WDFW Priority Habitats and Species, public view", "note": WA_NOTE.format(sp="elk")},
    "wa-deer": {"get": phs("wa_range_deer", "Occurrence_Name like '%deer%'"), "agency": "Washington Department of Fish and Wildlife", "short": "WDFW",
                "source": "WDFW Priority Habitats and Species, public view", "note": WA_NOTE.format(sp="deer")},
    "or-elk": {"get": ags("or_range_elk", ODFW, [("winter", 0)]), "agency": "Oregon Department of Fish and Wildlife", "short": "ODFW",
               "source": "ODFW elk winter range, eastern Oregon (2009, updated 2012)", "note": OR_NOTE.format(sp="elk")},
    "or-deer": {"get": ags("or_range_deer", ODFW, [("winter", 1)]), "agency": "Oregon Department of Fish and Wildlife", "short": "ODFW",
                "source": "ODFW deer winter range, eastern Oregon (2009, updated 2012)", "note": OR_NOTE.format(sp="deer")},
}


def build_one(planner, data, src):
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    by = {}
    for cls, geom in src["get"]():
        if cls and geom:
            by.setdefault(cls, []).append(make_valid(shape(geom)).buffer(0))
    if not by:
        raise RuntimeError("no seasonal range features")
    merged = {c: unary_union(gs).buffer(0) for c, gs in by.items()}
    merged_m = {c: transform(to_m, g).buffer(0) for c, g in merged.items()}
    key_ = planner if planner[:2] in PER_SPECIES else planner[:2]
    out = {}
    for u, g in unit_shapes(key_, data):
        if not g.area:
            continue
        sh = {}
        for c, m in merged_m.items():
            if g.intersects(m):
                a = g.intersection(m).area / g.area
                if a >= 0.005:
                    sh[c] = round(a, 3)
        if sh:
            out[u] = sh
    feats = []
    for c in ("year", "fall", "dist", "winter", "crucial", "conc", "migr", "calving"):
        if c in merged:
            g = merged[c]
            if c == "dist":   # winter range sits inside the general range: draw only the rest
                w = [merged[k] for k in ("winter", "crucial") if k in merged]
                if w:
                    g = g.difference(unary_union(w)).buffer(0)
            gm = json.loads(json.dumps(mapping(g.simplify(0.001, preserve_topology=True))), parse_float=lambda x: round(float(x), 4))
            feats.append({"type": "Feature", "properties": {"c": c}, "geometry": gm})
    doc = {"built": datetime.date.today().isoformat(), "agency": src["agency"], "short": src["short"], "source": src["source"], "note": src["note"],
           "classes": [c for c in ORDER if c in merged], "names": NAMES, "units": out}
    path = os.path.join(SITE_DATA, f"range-{planner}.json")
    with open(path, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    mpath = os.path.join(SITE_DATA, f"range-{planner}-map.json")
    with open(mpath, "w") as f:
        json.dump({"type": "FeatureCollection", "features": feats}, f, separators=(",", ":"))
    print(f"  {planner}: {len(out)} units with seasonal range; map {os.path.getsize(mpath) // 1024} KB")


def build(codes=None):
    print("Seasonal ranges")
    for p in planner_files():
        planner = os.path.basename(p)[:-5]
        if (codes and planner[:2] not in codes) or planner not in SOURCES:
            continue
        try:
            with open(p) as f:
                data = json.load(f)
            build_one(planner, data, SOURCES[planner])
        except Exception as e:  # agency GIS down: keep the last files
            print(f"  WARNING: {planner} seasonal ranges not rebuilt, keeping the existing files:", e)


if __name__ == "__main__":
    build(sys.argv[1:] or None)
