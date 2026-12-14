"""Public land beyond federal ground, and Idaho's Access Yes! properties, for each state's units.

Writes site/data/land-<st>.json:

  units  {unit: {fed, state, trust, wildlife, all, ay: [Access Yes! property]}}
         shares of the unit's area: huntable federal land (as in the planner files), state trust land
         (WA DNR, Idaho Dept. of Lands), state wildlife agency land (WDFW, IDFG), and all of it together
         with overlaps counted once

State land comes from the USGS Protected Areas Database (PAD-US 4.1, fee managers), leaving out land
PAD-US marks closed to the public and state parks (closed to hunting in general). Federal land is the
same Esri USA Federal Lands layer the state scripts use. Access Yes! (private land open to the public
through IDFG) comes from IDFG's public Access Yes! layer, placed in the units each property overlaps.

If a source can't be reached, the existing file is kept.
"""
import datetime
import json
import os

import pyproj
from shapely import make_valid
from shapely.geometry import shape
from shapely.ops import transform, unary_union

from common import ROOT, SITE_DATA, arcgis_query, cached, federal_lands

PADUS = ("https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/"
         "Fee_Managers_PADUS/FeatureServer/0/query")
STATE_KINDS = {"SDNR": "trust", "SDOL": "trust", "SLB": "trust", "SFW": "wildlife"}
ACCESS_YES = ("https://gisportal-idfg.idaho.gov/hosting/rest/services/Hosted/"
              "Access_Yes_2026_public/FeatureServer/0/query")
BBOX = {"wa": (-124.9, 45.5, -116.9, 49.1), "id": (-117.3, 41.9, -111.0, 49.1), "mt": (-116.1, 44.3, -104.0, 49.1), "or": (-124.8, 41.9, -116.4, 46.4),
        "wy": (-111.1, 40.95, -104.0, 45.05)}
# States whose elk and deer units are different maps get one land file per planner (land-wy-elk.json).
PER_SPECIES = {"wy"}
# PAD-US 4.1 holds only about 240,000 acres of Montana trust land (of some 5 million), so Montana's state land
# comes from BLM's Surface Management Agency layer ("State": every state agency), with FWP land from PAD-US
# as the wildlife part and the rest counted as trust land.
BLM_STATE = "https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_SMA_LimitedScale/MapServer/29/query"
STATE_FROM_BLM = {"mt"}
FINE_GEO = {"wa": ("wa_gmu_fine", "GMU_Num"), "mt": ("mt_hd_fine", "DISTRICT"), "or": ("or_wmu_fine", "UNIT_NUM"),
            "wy-elk": ("wy_elk_fine", "HUNTAREA"), "wy-deer": ("wy_deer_fine", "HUNTAREA")}   # finer unit outlines cached by the state script


def state_lands(st):
    names = ",".join("'%s'" % k for k in STATE_KINDS)
    return cached(f"{st}_state_lands", lambda: arcgis_query(
        PADUS, where=f"State_Nm='{st.upper()}' AND Mang_Name IN ({names}) AND (Pub_Access IS NULL OR Pub_Access <> 'XA')",
        out_fields="Mang_Name,Pub_Access", page=1000, order_by="OBJECTID", f="geojson", outSR=4326,
        maxAllowableOffset=0.0003, geometryPrecision=5))


def access_yes():
    return arcgis_query(ACCESS_YES, where="active='Y' AND biggame=1",
                        out_fields="id,name,acreage,accesspublicacres,accessbegin,accessend,landnotify,noveh,vehroads,vehgame,nocamp,nofire",
                        page=1000, order_by="objectid", f="geojson", outSR=4326, maxAllowableOffset=0.0002, geometryPrecision=5)


def day(ms):
    if not ms:
        return None
    try:
        return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).date().isoformat()
    except (TypeError, ValueError, OSError):
        return None


def unit_key(v):
    return str(int(v)) if isinstance(v, float) and v.is_integer() else str(v)


def unit_shapes(key_, data):
    """Unit outlines in metres (EPSG:5070): the state script's finer outlines when cached, else the planner's.
    Units drawn in several pieces are merged."""
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    feats, key = None, "unit"
    if key_ in FINE_GEO:
        path = os.path.join(ROOT, "pipeline", ".cache", FINE_GEO[key_][0] + ".json")
        if os.path.exists(path):
            with open(path) as f:
                feats, key = json.load(f), FINE_GEO[key_][1]
    if feats is None:
        feats = data["geo"]["features"]
    by = {}
    for f in feats:
        if f.get("geometry"):
            by.setdefault(unit_key(f["properties"][key]), []).append(make_valid(transform(to_m, shape(f["geometry"]))).buffer(0))
    return [(u, gs[0] if len(gs) == 1 else unary_union(gs).buffer(0)) for u, gs in by.items()]


def build_state(st, data, key_=None):
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    units = unit_shapes(key_ or st, data)
    fed = cached(f"{st}_federal", lambda: federal_lands(BBOX[st]))
    fed_g = unary_union([make_valid(transform(to_m, shape(f["geometry"]))) for f in fed if f.get("geometry")]).buffer(0)
    kinds = {"trust": [], "wildlife": []}
    for f in state_lands(st):
        k = STATE_KINDS.get(f["properties"].get("Mang_Name"))
        if k and f.get("geometry"):
            kinds[k].append(make_valid(transform(to_m, shape(f["geometry"]))))
    trust = unary_union(kinds["trust"]).buffer(0) if kinds["trust"] else None
    wild = unary_union(kinds["wildlife"]).buffer(0) if kinds["wildlife"] else None
    if st in STATE_FROM_BLM:
        blm = cached(f"{st}_blm_state", lambda: arcgis_query(BLM_STATE, where=f"ADMIN_ST='{st.upper()}'", out_fields="ADMIN_ST",
                                                             f="geojson", outSR=4326, maxAllowableOffset=0.001, geometryPrecision=5))
        allst = unary_union([make_valid(transform(to_m, shape(f["geometry"]))) for f in blm if f.get("geometry")]).buffer(0)
        trust = allst.difference(wild).buffer(0) if wild is not None else allst
    state = unary_union([g for g in (trust, wild) if g is not None]).buffer(0)
    every = unary_union([fed_g, state]).buffer(0)
    ay = []
    if st == "id":
        try:
            for f in access_yes():
                if f.get("geometry"):
                    ay.append((f["properties"], make_valid(transform(to_m, shape(f["geometry"]))).buffer(0)))
        except Exception as e:  # IDFG's GIS server down: no Access Yes! this time
            print("  note: Access Yes! layer not reached:", e)
            ay = None
    out = {}
    share = lambda g, x: round(g.intersection(x).area / g.area, 4) if x is not None and not x.is_empty and g.intersects(x) else 0
    for u, g in units:
        if not g.area:
            continue
        r = {"fed": share(g, fed_g), "state": share(g, state), "trust": share(g, trust), "wildlife": share(g, wild), "all": share(g, every)}
        if ay:
            props = []
            for p, pg in ay:
                if pg.is_empty or not g.intersects(pg):
                    continue
                a = g.intersection(pg).area
                if a < 0.05 * pg.area and a < 40e4:   # a sliver across the boundary (40 ha)
                    continue
                props.append({"id": p.get("id"), "name": (p.get("name") or "Access Yes! property").strip(),
                              "acres": p.get("acreage"), "publicAcres": p.get("accesspublicacres"),
                              "from": day(p.get("accessbegin")), "to": day(p.get("accessend")),
                              "notify": bool(p.get("landnotify")), "noVehicles": bool(p.get("noveh")),
                              "noCamping": bool(p.get("nocamp"))})
            r["ay"] = sorted(props, key=lambda x: -(x["acres"] or 0))
        out[u] = r
    return {"built": datetime.date.today().isoformat(), "accessYes": ay is not None and st == "id",
            "sources": ("BLM Surface Management Agency (state land) and USGS PAD-US 4.1 (FWP land); Esri USA Federal Lands" if st in STATE_FROM_BLM else
                        "USGS PAD-US 4.1 (state trust and state wildlife land not closed to the public); Esri USA Federal Lands")
                       + ("; IDFG Access Yes! properties open for big game" if st == "id" and ay is not None else ""),
            "units": out}


def build(codes=None):
    print("State land and access")
    from common import planner_files
    done = set()
    for p in planner_files():
        st = os.path.basename(p)[:2]
        key_ = os.path.basename(p)[:-5] if st in PER_SPECIES else st
        if key_ in done or (codes and st not in codes) or st not in BBOX:
            continue
        done.add(key_)
        try:
            with open(p) as f:
                data = json.load(f)
            res = build_state(st, data, key_)
            old = os.path.join(SITE_DATA, f"land-{key_}.json")
            if st == "id" and not res["accessYes"] and os.path.exists(old):
                # keep the Access Yes! lists from the last build that reached IDFG
                with open(old) as f:
                    prev = json.load(f)
                for u, r in res["units"].items():
                    if "ay" in prev["units"].get(u, {}):
                        r["ay"] = prev["units"][u]["ay"]
                res["accessYes"] = prev.get("accessYes", False)
                res["sources"] = prev.get("sources", res["sources"])
            with open(old, "w") as f:
                json.dump(res, f, separators=(",", ":"))
            vals = list(res["units"].values())
            print(f"  wrote site/data/land-{key_}.json: {len(vals)} units, median state land "
                  f"{sorted(v['state'] for v in vals)[len(vals) // 2]:.1%}, Access Yes! {'yes' if res['accessYes'] else 'no'}")
        except Exception as e:
            print(f"  WARNING: {st} land not rebuilt, keeping the existing file:", e)


if __name__ == "__main__":
    import sys
    build(sys.argv[1:] or None)
