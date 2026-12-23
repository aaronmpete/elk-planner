"""Write site/data/wilderness.json: the share of each unit that is designated wilderness.

No roads or vehicles there, so you walk or ride in, and Wyoming makes nonresidents bring a guide
(W.S. 23-2-401). Boundaries: USDA Forest Service, National Wilderness Areas. Then rebuilds finder.json,
which uses it. If the service is down the existing file is kept.

    python pipeline/wilderness.py
"""
import json
import os

import pyproj
from shapely import STRtree, make_valid
from shapely.geometry import shape
from shapely.ops import transform, unary_union

from common import SITE_DATA, arcgis_query

URL = "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_Wilderness_01/MapServer/0/query"
CODES = ["id-elk", "id-deer", "mt-elk", "mt-deer", "or-elk", "or-deer", "wa-elk", "wa-deer", "wy-elk", "wy-deer"]


def build():
    feats = arcgis_query(URL, out_fields="wildernessname", page=50, order_by="objectid", f="geojson", outSR=4326,
                         geometry="-125,40.9,-104,49.1", geometryType="esriGeometryEnvelope", inSR=4326,
                         spatialRel="esriSpatialRelIntersects", maxAllowableOffset=0.0005, geometryPrecision=5)
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    wild = [make_valid(transform(to_m, shape(f["geometry"]))) for f in feats if f.get("geometry")]
    print("  wilderness areas:", len(wild))
    if len(wild) < 60:      # the five states hold well over 100
        raise RuntimeError("too few wilderness areas returned")
    tree, out = STRtree(wild), {}
    for code in CODES:
        with open(os.path.join(SITE_DATA, code + ".json")) as f:
            geo = json.load(f)["geo"]
        parts = {}
        for f in geo["features"]:
            if f.get("geometry"):
                parts.setdefault(f["properties"]["unit"], []).append(make_valid(transform(to_m, shape(f["geometry"]))))
        o = {}
        for u, gs in parts.items():
            g = unary_union(gs)
            near = [wild[i] for i in tree.query(g)]
            share = unary_union([w.intersection(g) for w in near]).area / g.area if near and g.area else 0
            if share >= 0.01:
                o[u] = round(min(share, 1), 3)
        out[code] = o
        print("  ", code, len(o), sorted(o.items(), key=lambda x: -x[1])[:6])
    with open(os.path.join(SITE_DATA, "wilderness.json"), "w") as f:
        json.dump(out, f, separators=(",", ":"))


if __name__ == "__main__":
    build()
    import finder
    finder.build()
