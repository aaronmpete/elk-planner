"""Write site/data/states.json: a small index of every built state for the home page."""
import json
import os

from shapely import make_valid
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.ops import unary_union

from common import SITE_DATA, d3_geometry


def build(codes):
    out = []
    for code in codes:
        path = os.path.join(SITE_DATA, code + ".json")
        if not os.path.exists(path):
            continue
        with open(path) as f:
            d = json.load(f)
        C = d["config"]
        last = C["lastYear"]
        years = set(range(last - 4, last + 1))
        cols = d["harvest"]["cols"]
        rows = [dict(zip(cols, r)) for r in d["harvest"]["rows"]]
        succ = {}
        for w in C["weapons"]:
            if d["statewide"]:
                ys = [s for s in d["statewide"] if s["method"] == w["key"] and s["year"] in years]
            else:
                ys = [r for r in rows if r["method"] == w["key"] and r["year"] in years]
            n = sum(s["hunters"] for s in ys)
            succ[w["label"]] = round(sum(s["harvest"] for s in ys) / n, 4) if n else None
        u = unary_union([make_valid(shape(f["geometry"])).buffer(0.01) for f in d["geo"]["features"]]).buffer(-0.01)
        polys = [u] if u.geom_type == "Polygon" else list(u.geoms)
        shape_ = MultiPolygon([Polygon(p.exterior) for p in polys if p.area > 0.002]).simplify(0.02)
        out.append({"code": code, "name": C["name"], "title": C["title"], "tagMode": C["tagMode"],
                    "units": len(d["units"]), "unitsWord": C["unitsWord"], "firstYear": C["firstYear"],
                    "lastYear": last, "built": d["built"], "success5": succ,
                    "outline": d3_geometry(mapping(shape_), nd=2),
                    "mesh": [d3_geometry(mapping(make_valid(shape(f["geometry"])).simplify(0.012)), nd=2)
                             for f in d["geo"]["features"]]})
        out[-1]["mesh"] = [g for g in out[-1]["mesh"] if g]
    with open(os.path.join(SITE_DATA, "states.json"), "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"  wrote site/data/states.json: {[s['code'] for s in out]}")
