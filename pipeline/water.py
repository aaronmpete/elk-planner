"""Water: springs and seeps (USGS National Hydrography Dataset points) and places named a wallow
(USGS Geographic Names Information System), for every planner unit.

Output per map (land key: state, or wy-elk / wy-deer):
  site/data/water-<key>.json      springs and named wallows per unit, and springs per square mile
  site/data/water-<key>-map.json  every spring and wallow as [lon, lat, name index] for the unit map's Water layer
Keeps the last files for a state whose source can't be reached.
"""
import datetime
import json
import os
import sys
import warnings

import numpy as np
import pyproj
import shapely

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from common import SITE_DATA, cached, get_json, planner_files  # noqa: E402
from land import BBOX, PER_SPECIES, unit_shapes  # noqa: E402

warnings.filterwarnings("ignore", category=DeprecationWarning)
NHD = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer/0/query"   # NHDPoint; FType 458 = spring/seep
GNIS = "https://carto.nationalmap.gov/arcgis/rest/services/geonames/MapServer/{}/query"
SOURCE = "USGS National Hydrography Dataset (springs and seeps) and Geographic Names Information System (places named a wallow)"


def springs(st):
    def get():
        x0, y0, x1, y1 = BBOX[st]
        out, off = [], 0
        while True:
            d = get_json(NHD, {"where": "ftype=458", "geometry": f"{x0},{y0},{x1},{y1}", "geometryType": "esriGeometryEnvelope",
                               "inSR": 4326, "spatialRel": "esriSpatialRelIntersects", "outFields": "gnis_name", "outSR": 4326,
                               "resultOffset": off, "resultRecordCount": 2000, "orderByFields": "OBJECTID", "f": "json"})
            if "error" in d:
                raise RuntimeError(f"NHD error: {d['error']}")
            fs = d.get("features", [])
            out += [[round(f["geometry"]["x"], 5), round(f["geometry"]["y"], 5), (f["attributes"].get("GNIS_NAME") or "").strip()]
                    for f in fs if f.get("geometry")]
            off += len(fs)
            if not fs or not d.get("exceededTransferLimit"):
                return out
    return cached(f"water_springs_{st}", get)


def wallows():
    def get():
        out = []
        for layer in (5, 7):   # landforms; other hydrographic features (springs, swamps, lakes)
            d = get_json(GNIS.format(layer), {"where": "UPPER(gaz_name) LIKE '%WALLOW%' AND UPPER(gaz_name) NOT LIKE '%WALLOWA%' "
                                                       "AND state_alpha IN ('ID','MT','OR','WA','WY')",
                                              "outFields": "gaz_name,gaz_featureclass", "outSR": 4326, "returnGeometry": "true", "f": "json"})
            if "error" in d:
                raise RuntimeError(f"GNIS error: {d['error']}")
            out += [[round(f["geometry"]["x"], 5), round(f["geometry"]["y"], 5), f["attributes"]["gaz_name"].strip(), f["attributes"]["gaz_featureclass"]]
                    for f in d.get("features", []) if (f.get("geometry") or {}).get("x") is not None and (f.get("geometry") or {}).get("y") is not None]
        return out
    return cached("water_wallows", get)


def build_key(key_, st, data, wal):
    sp = springs(st)
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True)
    shapes = unit_shapes(key_, data)
    allpts = sp + [[w[0], w[1], w[2]] for w in wal]
    xs, ys = to_m.transform(np.array([p[0] for p in allpts]), np.array([p[1] for p in allpts]))
    nsp = len(sp)
    units, inside = {}, np.zeros(len(allpts), bool)
    for u, g in shapes:
        if not g.area:
            continue
        x0, y0, x1, y1 = g.bounds
        cand = np.nonzero((xs >= x0) & (xs <= x1) & (ys >= y0) & (ys <= y1))[0]
        hit = cand[shapely.contains_xy(g, xs[cand], ys[cand])] if len(cand) else cand
        inside[hit] = True
        s = int((hit < nsp).sum()); w = int((hit >= nsp).sum())
        sqmi = g.area / 1e6 * 0.386102
        units[u] = {"springs": s, "wallows": w, "perSqMi": round(s / sqmi, 3) if sqmi else None}
    names, idx = [], {}
    def ni(n):
        if not n:
            return -1
        if n not in idx:
            idx[n] = len(names); names.append(n)
        return idx[n]
    pts = [[p[0], p[1], ni(p[2])] for i, p in enumerate(sp) if inside[i]]
    wl = [[w[0], w[1], w[2]] for i, w in enumerate(wal) if inside[nsp + i]]
    doc = {"built": datetime.date.today().isoformat(), "source": SOURCE, "units": units}
    with open(os.path.join(SITE_DATA, f"water-{key_}.json"), "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    mpath = os.path.join(SITE_DATA, f"water-{key_}-map.json")
    with open(mpath, "w") as f:
        json.dump({"springs": pts, "names": names, "wallows": wl}, f, separators=(",", ":"))
    print(f"  water-{key_}: {len(pts)} springs and {len(wl)} named wallows in {len(units)} units; map {os.path.getsize(mpath) // 1024} KB")


def build(codes=None):
    print("Water (springs and wallows)")
    done = set()
    try:
        wal = wallows()
    except Exception as e:
        print("  note: named wallows not reached:", e)
        wal = []
    for p in planner_files():
        planner = os.path.basename(p)[:-5]
        st = planner[:2]
        key_ = planner if st in PER_SPECIES else st
        if key_ in done or (codes and st not in codes) or st not in BBOX:
            continue
        done.add(key_)
        try:
            with open(p) as f:
                data = json.load(f)
            build_key(key_, st, data, wal)
        except Exception as e:  # USGS down: keep the last files
            print(f"  WARNING: {key_} water not rebuilt, keeping the existing files:", e)


if __name__ == "__main__":
    build(sys.argv[1:] or None)
