"""Springs, seeps and named still water around each Flyway Forecast hunting area.

Source: USGS National Hydrography Dataset (high resolution), hydro.nationalmap.gov/arcgis/rest/services/nhd.
  - NHDPoint, FType 458 = Spring/Seep. Springs run on groundwater and stay open all winter, so they're where
    ducks go when ponds and lakes lock up.
  - NHD waterbodies, FType 390 = Lake/Pond, 436 = Reservoir: the biggest named ones near each area.

Writes site/data/flyway-water.json, read by site/waterfowl/. Run: python pipeline/flyway_water.py
Springs don't move, so this runs monthly (.github/workflows/flyway-water.yml), not hourly.
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import SITE_DATA, arcgis_query, get_json  # noqa: E402

NHD = "https://hydro.nationalmap.gov/arcgis/rest/services/nhd/MapServer"
RADIUS_KM = 40

# id, lat, lon: the hunting areas in site/waterfowl/index.html (WA, OR, ID, MT)
AREAS = [
    ("mt_bowd", 48.4, -107.6), ("mt_freez", 47.7, -112.0), ("mt_flat", 48.0, -114.2), ("id_koot", 48.7, -116.4),
    ("wa_skagit", 48.4, -122.4), ("wa_spok", 47.4, -117.55), ("wa_basin", 47.13, -119.28),
    ("wa_potholes", 46.98, -119.35),
    ("wa_cnwr", 46.95, -119.18),
    ("wa_desert", 47.05, -119.55),
    ("wa_lenore", 47.45, -119.48),
    ("wa_banks", 47.75, -119.25),
    ("wa_hanford", 46.62, -119.45),
    ("wa_mesa", 46.58, -119.02),
    ("wa_ritz", 47.13, -118.38),
    ("wa_sprague", 47.25, -117.98),
    ("wa_snake", 46.45, -118.6),
    ("wa_walla", 46.05, -118.4),
    ("wa_yakima", 46.3, -120.15),
    ("wa_vantage", 46.95, -119.98),
    ("wa_wenatchee", 47.35, -120.15),
    ("wa_okanogan", 48.4, -119.55),
    ("wa_roosevelt", 47.95, -118.3),
    ("wa_kalispel", 48.3, -117.3),
    ("wa_palouse", 46.75, -117.4),
    ("wa_asotin", 46.4, -117.05),
 ("wa_tri", 46.2, -119.0), ("wa_ridge", 45.8, -122.75),
    ("or_will", 44.9, -123.1), ("id_treas", 43.6, -116.6), ("or_malheur", 43.3, -118.8),
    ("id_magic", 42.6, -114.5), ("or_klam", 42.0, -121.6),
]


def km(lat1, lon1, lat2, lon2):
    x = (lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2)) * 111
    return math.hypot(x, (lat2 - lat1) * 111)


def envelope(lat, lon, r_km):
    dlat = r_km / 111
    dlon = r_km / (111 * math.cos(math.radians(lat)))
    return f"{lon - dlon},{lat - dlat},{lon + dlon},{lat + dlat}"


def find_layers():
    """Layer ids by name, so a renumbered service doesn't break the build."""
    svc = get_json(NHD, {"f": "json"})
    layers = {l["name"].lower(): l["id"] for l in svc.get("layers", [])}
    point = next((i for n, i in layers.items() if n == "point" or n.startswith("point")), 0)
    wb = next((i for n, i in layers.items() if "waterbody" in n and "large" in n), None)
    if wb is None:
        wb = next((i for n, i in layers.items() if "waterbody" in n), None)
    return point, wb


def field(attrs, name):
    for k, v in attrs.items():
        if k.lower() == name:
            return v
    return None


def main():
    point_layer, wb_layer = find_layers()
    out = {"source": "USGS National Hydrography Dataset (NHD High Resolution)", "radius_km": RADIUS_KM, "areas": {}}
    for aid, lat, lon in AREAS:
        geo = dict(geometry=envelope(lat, lon, RADIUS_KM), geometryType="esriGeometryEnvelope", inSR=4326, outSR=4326,
                   spatialRel="esriSpatialRelIntersects", returnGeometry="true")
        springs = []
        for f in arcgis_query(f"{NHD}/{point_layer}/query", where="ftype=458", out_fields="gnis_name,ftype", f="geojson", **geo):
            x, y = f["geometry"]["coordinates"][:2]
            d = km(lat, lon, y, x)
            if d <= RADIUS_KM:
                springs.append({"n": (f.get("properties") or {}).get("gnis_name") or None, "lat": round(y, 5), "lon": round(x, 5), "km": round(d, 1)})
        springs.sort(key=lambda s: s["km"])
        lakes = []
        if wb_layer is not None:
            try:
                rows = arcgis_query(f"{NHD}/{wb_layer}/query", where="ftype IN (390,436) AND gnis_name IS NOT NULL AND areasqkm > 0.5",
                                    out_fields="gnis_name,ftype,areasqkm", **{**geo, "returnGeometry": "false"})
                seen = {}
                for a in rows:
                    n = field(a, "gnis_name")
                    area = field(a, "areasqkm") or 0
                    if n and area > seen.get(n, {}).get("sqkm", 0):
                        seen[n] = {"n": n, "type": "reservoir" if field(a, "ftype") == 436 else "lake", "sqkm": round(area, 2)}
                lakes = sorted(seen.values(), key=lambda w: -w["sqkm"])[:8]
            except Exception as e:  # waterbodies are extra; springs are the point
                print(f"  {aid}: waterbodies skipped ({e})")
        out["areas"][aid] = {
            "springs": springs[:150],
            "spring_count": len(springs),
            "named_springs": sorted({s["n"] for s in springs if s["n"]})[:25],
            "lakes": lakes,
        }
        print(f"{aid}: {len(springs)} springs/seeps, {len(lakes)} named lakes")
    path = os.path.join(SITE_DATA, "flyway-water.json")
    with open(path, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print("wrote", path)


if __name__ == "__main__":
    main()
