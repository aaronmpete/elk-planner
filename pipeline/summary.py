"""Write site/data/states.json: every state with a planner, its outline and unit lines for the
home page map, and a short summary of each species planner it has."""
import glob
import json
import os

from shapely import make_valid
from shapely.geometry import MultiPolygon, Polygon, mapping, shape
from shapely.ops import unary_union

from common import SITE_DATA, d3_geometry, planner_files

SPECIES_ORDER = ["elk", "deer", "mule-deer", "whitetail", "pronghorn", "moose", "bighorn", "goat", "waterfowl"]


# hunting areas per state in the waterfowl forecast (AREAS in site/waterfowl/index.html)
WATERFOWL_AREAS = {"wa": 24, "or": 3, "id": 3, "mt": 3}


def species_summary(d):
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
    sp = C.get("species", {"key": "elk", "name": "Elk"})
    return {"key": sp["key"], "name": sp["name"], "path": "/" + C["state"] + "/" + sp["key"] + "/",
            "tagMode": C["tagMode"], "tags": C.get("tags"), "units": len(d["units"]), "unitsWord": C["unitsWord"],
            "firstYear": C["firstYear"], "lastYear": last, "built": d["built"], "success5": succ}


def build():
    states = {}
    for path in planner_files():
        with open(path) as f:
            d = json.load(f)
        C = d["config"]
        code = os.path.basename(path).split("-")[0]
        st = states.setdefault(code, {"code": code, "slug": C["state"], "name": C["name"], "species": [], "geo": d["geo"]})
        st["species"].append(species_summary(d))
    out = []
    for code, st in states.items():
        feats = st.pop("geo")["features"]
        u = unary_union([make_valid(shape(f["geometry"])).buffer(0.01) for f in feats]).buffer(-0.01)
        polys = [u] if u.geom_type == "Polygon" else list(u.geoms)
        st["outline"] = d3_geometry(mapping(MultiPolygon([Polygon(p.exterior) for p in polys if p.area > 0.002]).simplify(0.02)), nd=2)
        st["mesh"] = [g for g in (d3_geometry(mapping(make_valid(shape(f["geometry"])).simplify(0.012)), nd=2) for f in feats) if g]
        if code in WATERFOWL_AREAS:  # the Flyway Forecast (site/waterfowl/) covers these states
            st["species"].append({"key": "waterfowl", "name": "Waterfowl", "path": f"/waterfowl/?st={code}", "kind": "forecast", "areas": WATERFOWL_AREAS[code]})
        st["species"].sort(key=lambda s: SPECIES_ORDER.index(s["key"]) if s["key"] in SPECIES_ORDER else 99)
        out.append(st)
    out.sort(key=lambda s: s["name"])
    nav = [{"code": s["code"], "slug": s["slug"], "name": s["name"],
            "species": [{"key": x["key"], "name": x["name"], "path": x["path"]} for x in s["species"]]} for s in out]
    with open(os.path.join(SITE_DATA, "nav.json"), "w") as f:
        json.dump(nav, f, separators=(",", ":"))
    with open(os.path.join(SITE_DATA, "states.json"), "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print("  wrote site/data/states.json:", [(s["code"], [x["key"] for x in s["species"]]) for s in out])
