"""Wildfire history by unit, from the National Interagency Fire Center's Interagency Fire Perimeter History
(every agency's final fire perimeters, decades back).

For each unit: the share of its area burned in three age bands (fresh 0-2 years, forage 3-10 years,
older 11-25 years, counting each acre once in its most recent burn) and the fires that burned the most of
it. Also a simplified map of the larger fires for the unit maps.

Writes site/data/fire-<state>.json: {"updated", "year", "bands", "units": {unit: {fresh, forage, older,
burned10, fires: [[name, year, acres in unit]]}}, "map": GeoJSON of fires >= MAP_ACRES}.
"""
import collections
import datetime
import json
import os

import pyproj
from shapely import make_valid
from shapely.geometry import mapping, shape
from shapely.ops import transform, unary_union

from common import SITE_DATA, arcgis_query, cached
from land import BBOX, PER_SPECIES, unit_shapes

FIRES = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/InterAgencyFirePerimeterHistory_All_Years_View/FeatureServer/0/query"
# The history layer is complete through 2019; later fires come from NIFC's WFIGS interagency perimeters.
RECENT = "https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Interagency_Perimeters/FeatureServer/0/query"
SPLIT = 2020
NOW = datetime.date.today().year   # the age bands count back from this year
FIRST = NOW - 25
MIN_ACRES = 100      # smaller fires barely register at unit scale
MAP_ACRES = 1000     # fires drawn on the unit maps
KM2_ACRES = 247.105
BANDS = [("fresh", 0, 2), ("forage", 3, 10), ("older", 11, 25)]


def safe_union(gs):
    """unary_union that survives the odd invalid perimeter: repair, then snap to a 1 m grid as a last resort."""
    try:
        return unary_union(gs)
    except Exception:
        pass
    fixed = [make_valid(g).buffer(0) for g in gs]
    try:
        return unary_union(fixed)
    except Exception:
        import shapely
        return shapely.union_all(fixed, grid_size=1.0)


def poly(g):
    """Polygon parts only: make_valid and overlays can leave stray lines and points."""
    from shapely.geometry import MultiPolygon, Polygon
    if g is None or g.is_empty:
        return Polygon()
    if g.geom_type in ("Polygon", "MultiPolygon"):
        return g
    parts = [x for x in getattr(g, "geoms", []) if x.geom_type in ("Polygon", "MultiPolygon")]
    return unary_union(parts) if parts else Polygon()


def fires(st):
    box = dict(geometry=",".join(str(v) for v in BBOX[st]), geometryType="esriGeometryEnvelope", inSR=4326,
               spatialRel="esriSpatialRelIntersects", outSR=4326, maxAllowableOffset=0.0008, geometryPrecision=5)

    def old():
        return arcgis_query(FIRES, where=f"FIRE_YEAR_INT >= {FIRST} AND FIRE_YEAR_INT < {SPLIT} AND GIS_ACRES >= {MIN_ACRES}",
                            out_fields="INCIDENT,FIRE_YEAR_INT,GIS_ACRES", page=500, order_by="OBJECTID", f="geojson", **box)

    def new():
        rows = arcgis_query(RECENT, where=f"poly_GISAcres >= {MIN_ACRES} AND attr_FireDiscoveryDateTime >= DATE '{SPLIT}-01-01' "
                                          "AND attr_IncidentTypeCategory = 'WF'",
                            out_fields="poly_IncidentName,attr_IncidentName,poly_GISAcres,attr_FireDiscoveryDateTime", page=500,
                            order_by="OBJECTID", f="geojson", **box)
        for f in rows:   # same fields as the history layer
            p = f["properties"]
            t = p.get("attr_FireDiscoveryDateTime")
            f["properties"] = {"INCIDENT": p.get("attr_IncidentName") or p.get("poly_IncidentName"), "GIS_ACRES": p.get("poly_GISAcres"),
                               "FIRE_YEAR_INT": datetime.datetime.fromtimestamp(t / 1000, datetime.timezone.utc).year if t else None}
        return rows
    return cached(f"{st}_fires_{FIRST}_{SPLIT}", old) + cached(f"{st}_fires_recent_{SPLIT}_{datetime.date.today().isoformat()[:7]}", new)


def build_state(st, data, key_=None):
    key_ = key_ or st
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    units = [(u, poly(make_valid(g).buffer(0))) for u, g in unit_shapes(key_, data)]
    raw = fires(st)
    # The history keeps several records for some fires (agencies, re-mapping): merge by name and year.
    by_fire = collections.defaultdict(list)
    for f in raw:
        p, g = f["properties"], f.get("geometry")
        if not g or not p.get("FIRE_YEAR_INT"):
            continue
        name = (p.get("INCIDENT") or "Unnamed").strip().title()
        try:
            gg = poly(make_valid(shape(g)))
        except Exception:
            try:
                gg = poly(shape(g).buffer(0))
            except Exception:
                continue
        by_fire[(name, int(p["FIRE_YEAR_INT"]))].append(gg)
    fires_m = []
    for (name, yr), gs in by_fire.items():
        g = poly(safe_union(gs).buffer(0))
        if not g.is_empty:
            fires_m.append((name, yr, g, poly(make_valid(transform(to_m, g)).buffer(0))))
    print(f"  {st}: {len(raw)} fire records, {len(fires_m)} fires since {FIRST}")
    by_year = collections.defaultdict(list)
    for name, yr, g, gm in fires_m:
        by_year[yr].append(gm)
    year_union = {y: poly(safe_union(gs).buffer(0)) for y, gs in by_year.items()}
    out = {}
    for u, ug in units:
        if ug.is_empty or not ug.area:
            continue
        seen = None   # area already counted in a more recent burn
        res = {}
        for key, a, b in BANDS:
            parts = [poly(year_union[y].intersection(ug)) for y in range(NOW - b, NOW - a + 1) if y in year_union and year_union[y].intersects(ug)]
            band = poly(unary_union(parts).buffer(0)) if parts else None
            if band is not None and seen is not None:
                band = poly(band.difference(seen))
            res[key] = round(band.area / ug.area, 4) if band is not None and not band.is_empty else 0
            if band is not None and not band.is_empty:
                seen = band if seen is None else poly(unary_union([seen, band]))
        last10 = [poly(year_union[y].intersection(ug)) for y in range(NOW - 10, NOW + 1) if y in year_union and year_union[y].intersects(ug)]
        res["burned10"] = round(poly(unary_union(last10)).area / ug.area, 4) if last10 else 0
        hits = []
        for name, yr, g, gm in fires_m:
            if gm.intersects(ug):
                a = poly(gm.intersection(ug)).area / 1e6 * KM2_ACRES
                if a >= 50:
                    hits.append([name, yr, round(a)])
        hits.sort(key=lambda x: (-x[2]))
        res["fires"] = hits[:12]
        res["nFires"] = len(hits)
        if any(res[k] for k, _, _ in BANDS) or hits:
            out[u] = res
    feats = [{"type": "Feature", "properties": {"n": name, "y": yr},
              "geometry": json.loads(json.dumps(mapping(g.simplify(0.002, preserve_topology=True)), default=float))}
             for name, yr, g, gm in fires_m if gm.area / 1e6 * KM2_ACRES >= MAP_ACRES]
    for f in feats:   # trim coordinates to 3 decimals (about 100 m)
        f["geometry"] = json.loads(json.dumps(f["geometry"]), parse_float=lambda x: round(float(x), 3))
    doc = {"updated": datetime.date.today().isoformat(), "year": NOW, "first": FIRST,
           "bands": {k: [NOW - b, NOW - a] for k, a, b in BANDS},
           "source": "National Interagency Fire Center: Interagency Fire Perimeter History (to 2019) and WFIGS interagency fire perimeters (2020 on)",
           "units": out}
    path = os.path.join(SITE_DATA, f"fire-{key_}.json")
    with open(path, "w") as f:
        json.dump(doc, f, separators=(",", ":"))
    mpath = os.path.join(SITE_DATA, f"fire-{key_}-map.json")   # only unit pages load the perimeters
    with open(mpath, "w") as f:
        json.dump({"type": "FeatureCollection", "year": NOW, "features": feats}, f, separators=(",", ":"))
    print(f"  wrote fire-{key_}.json ({len(out)} units with burns, {os.path.getsize(path) // 1024} KB) and the map ({len(feats)} fires, {os.path.getsize(mpath) // 1024} KB)")


def build(codes):
    states = sorted({c.split("-")[0] for c in codes})
    for st in states:
        for sp in (("elk", "deer") if st in PER_SPECIES else ("elk",)):
            path = os.path.join(SITE_DATA, f"{st}-{sp}.json")
            if not os.path.exists(path):
                continue
            with open(path) as f:
                data = json.load(f)
            try:
                build_state(st, data, f"{st}-{sp}" if st in PER_SPECIES else st)
            except Exception as e:
                print(f"  note: wildfire history for {st} {sp} not built: {e}")


if __name__ == "__main__":
    build(["id", "mt", "or", "wa", "wy"])
