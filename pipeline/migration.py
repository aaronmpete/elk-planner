"""Mule deer migration corridors, summarised per hunting unit and simplified for the map.

The corridors come from GPS-collared deer, mapped by each state with the USGS Corridor Mapping
Team ("Ungulate Migrations of the Western United States"). USGS's own downloads leave out
Idaho's herds, but Idaho Fish and Game publishes the same corridors on its ArcGIS service.

Each corridor polygon is graded by how many of the herd's collared deer used it:
  1  a single deer        2  2 deer up to 10%        3  10–20%        4  more than 20%
  9  stopover (where deer pause to feed during migration)
"""
import json

import pyproj
import shapely
from shapely import make_valid
from shapely.geometry import shape, mapping
from shapely.ops import transform, unary_union

from common import arcgis_query, cached, d3_geometry

IDFG_MULE_DEER = ("https://services.arcgis.com/FjJI5xHF2dUPVrgK/ArcGIS/rest/services/"
                  "Mule_Deer/FeatureServer/0/query")
IDFG_LEVELS = {"1 individual": 1, "2 individuals to 10%": 2, "10 to 20%": 3, "greater than 20%": 4, "Stopover": 9}
HERD_FIXES = {"Pioneer Reservior - BLM Road": "Pioneer Reservoir - BLM Road", "Bennett- Teapot": "Bennett-Teapot"}


def idaho_mule_deer():
    """IDFG's mule deer corridor and stopover polygons as [(herd, level, geometry)]."""
    feats = cached("id_mule_deer_migration", lambda: arcgis_query(
        IDFG_MULE_DEER, out_fields="herd,migrationc", page=200, f="geojson", outSR=4326,
        maxAllowableOffset=0.0005, geometryPrecision=5))
    out = []
    for f in feats:
        p = f["properties"]
        lv = IDFG_LEVELS.get((p.get("migrationc") or "").strip())
        if lv is None or not f.get("geometry"):
            continue
        herd = (p.get("herd") or "").strip()
        out.append((HERD_FIXES.get(herd, herd), lv, f["geometry"]))
    return out


def summarise(pieces, unit_features, key="unit"):
    """Per-unit corridor shares and herds, and simplified map shapes (one per herd and level)."""
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    to_ll = pyproj.Transformer.from_crs(5070, 4326, always_xy=True).transform
    by = {}
    for herd, lv, geom in pieces:
        by.setdefault((herd, lv), []).append(make_valid(transform(to_m, shape(geom))).buffer(0))
    shapes = {k: unary_union(v) for k, v in by.items()}
    corridor = unary_union([g for (h, lv), g in shapes.items() if lv < 9])
    busy = unary_union([g for (h, lv), g in shapes.items() if lv == 4])
    stop = unary_union([g for (h, lv), g in shapes.items() if lv == 9])
    units = {}
    for f in unit_features:
        g = make_valid(transform(to_m, shape(f["geometry"]))).buffer(0)
        a = g.area
        if not a:
            continue
        herds = sorted({h for (h, lv), s in shapes.items() if lv < 9 and s.intersection(g).area / a > 0.005})
        units[str(f["properties"][key])] = {
            "migration": round(g.intersection(corridor).area / a, 4),
            "migrationBusy": round(g.intersection(busy).area / a, 4),
            "migrationStop": round(g.intersection(stop).area / a, 4),
            "herds": herds,
        }
    feats = []
    for (herd, lv), g in sorted(shapes.items()):
        s = shapely.set_precision(transform(to_ll, g.simplify(800, preserve_topology=True)), 0.001)
        geo = d3_geometry(mapping(s), nd=3) if not s.is_empty else None
        if geo:
            feats.append({"type": "Feature", "properties": {"herd": herd, "level": lv}, "geometry": geo})
    return units, {"type": "FeatureCollection", "features": feats}


def layer(pieces, unit_features, species, source, note):
    """Everything a planner file needs: per-unit figures and the map layer."""
    units, geo = summarise(pieces, unit_features)
    herds = sorted({h for h, lv, g in pieces})
    print(f"  migration: {len(herds)} herds, {sum(1 for u in units.values() if u['migration'] > 0)} units touched, "
          f"{len(json.dumps(geo)) // 1024} KB of shapes")
    return units, {"species": species, "herds": len(herds), "source": source, "note": note, "geo": geo}
