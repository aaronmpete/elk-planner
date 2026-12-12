"""Shared helpers for the state build scripts.

Every state script turns its agency's data into one JSON file in site/data/
with the same shape, so the front end never needs to know which state it is
showing. See README.md for the format.
"""
import json
import os
import time
import urllib.parse
import urllib.request
from datetime import date

from shapely import make_valid
from shapely.geometry import MultiPolygon, mapping, shape
from shapely.geometry.polygon import orient
from shapely.ops import transform, unary_union
import pyproj

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE_DATA = os.path.join(ROOT, "site", "data")
CACHE = os.path.join(ROOT, "pipeline", ".cache")

# Federal land managers whose ground is generally open to hunting.
# National parks are left out because they are closed to hunting.
FEDERAL_LANDS = ("https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/"
                 "USA_Federal_Lands/FeatureServer/0/query")
HUNTABLE_AGENCIES = ("Forest Service", "Bureau of Land Management",
                     "Bureau of Reclamation", "Fish and Wildlife Service")


def planner_files():
    """site/data/<st>-<species>.json for every planner (not the -migration files beside them)."""
    import glob
    import re
    return [p for p in sorted(glob.glob(os.path.join(SITE_DATA, "*-*.json")))
            if re.fullmatch(r"[a-z]{2}-[a-z]+", os.path.basename(p)[:-5])]


def get_json(url, params=None, tries=4):
    """GET a URL and parse JSON, retrying on network hiccups."""
    if params:
        url = url + "?" + urllib.parse.urlencode(params)
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "elk-planner data build"})
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.loads(r.read().decode("utf-8"))
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(3 * (i + 1))


def arcgis_query(url, where="1=1", out_fields="*", page=2000, order_by=None, **extra):
    """Page through an ArcGIS REST query and return every feature's attributes
    (f=json) or every GeoJSON feature (f=geojson)."""
    fmt = extra.pop("f", "json")
    rows, offset = [], 0
    while True:
        params = {"where": where, "outFields": out_fields, "resultOffset": offset,
                  "resultRecordCount": page, "f": fmt, **extra}
        if order_by:
            params["orderByFields"] = order_by
        d = get_json(url, params)
        if "error" in d:
            raise RuntimeError(f"ArcGIS error from {url}: {d['error']}")
        feats = d.get("features", [])
        rows += feats if fmt == "geojson" else [f["attributes"] for f in feats]
        offset += len(feats)
        more = d.get("exceededTransferLimit") or d.get("properties", {}).get("exceededTransferLimit")
        if not feats or not more:
            return rows


def cached(name, fn):
    """Run fn() once and keep its result in pipeline/.cache so reruns are fast.
    Delete the cache folder to force a fresh download."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name + ".json")
    if os.path.exists(path):
        with open(path) as f:
            return json.load(f)
    data = fn()
    with open(path, "w") as f:
        json.dump(data, f)
    return data


def federal_lands(bbox):
    """Huntable federal land polygons (GeoJSON features) inside a lon/lat bbox."""
    where = "Agency IN (" + ",".join("'%s'" % a for a in HUNTABLE_AGENCIES) + ")"
    return arcgis_query(FEDERAL_LANDS, where=where, out_fields="Agency", page=1000, order_by="OBJECTID",
                        f="geojson", geometry=",".join(str(v) for v in bbox),
                        geometryType="esriGeometryEnvelope", inSR=4326,
                        spatialRel="esriSpatialRelIntersects", outSR=4326,
                        maxAllowableOffset=0.0003, geometryPrecision=5)


def public_shares(unit_features, fed_features, key="unit"):
    """Share of each unit's area that is huntable federal land, and its area in km².
    Areas are measured in an equal-area projection (EPSG:5070)."""
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    fed = unary_union([make_valid(transform(to_m, shape(f["geometry"])))
                       for f in fed_features if f.get("geometry")]).buffer(0)
    out = []
    for f in unit_features:
        g = make_valid(transform(to_m, shape(f["geometry"]))).buffer(0)
        a = g.area
        out.append({"unit": str(f["properties"][key]),
                    "publicShare": round(g.intersection(fed).area / a, 4) if a else None,
                    "areaKm2": round(a / 1e6, 1)})
    return out


def round_coords(c, nd=3):
    if isinstance(c[0], (list, tuple)):
        return [round_coords(i, nd) for i in c]
    return [round(c[0], nd), round(c[1], nd)]


def d3_geometry(geom, nd=3):
    """Make a geometry safe for d3-geo: valid, polygons only, exterior rings
    clockwise (d3 reads counterclockwise rings as 'the whole globe minus this')."""
    g = make_valid(shape(geom))
    polys = [g] if g.geom_type == "Polygon" else [p for p in getattr(g, "geoms", []) if p.geom_type == "Polygon"]
    polys = [p for p in polys if not p.is_empty and p.area > 0]
    if not polys:
        return None
    mp = MultiPolygon([orient(p, sign=-1.0) for p in polys])
    return {"type": "MultiPolygon", "coordinates": round_coords(json.loads(json.dumps(mapping(mp)["coordinates"])), nd)}


def outline(features, pick):
    """One merged outline of the features where pick(f) is true (e.g. a tag area)."""
    u = unary_union([make_valid(shape(f["geometry"])).buffer(0.002) for f in features if pick(f)])
    return d3_geometry(mapping(u.buffer(-0.002).simplify(0.003)))


def harvest_row(method, unit, year, harvest, hunters, antlered=None, spike_pct=None, six_pct=None, days=None):
    """One unit-weapon-year row in the standard column order (see HARVEST_COLS)."""
    return [method, str(unit), int(year), int(harvest), int(hunters),
            None if antlered is None else int(antlered), spike_pct, six_pct,
            None if days is None else int(days)]


HARVEST_COLS = ["method", "unit", "year", "harvest", "hunters", "antlered", "spikePct", "sixPct", "days"]


def write_state(code, config, harvest_rows, units, zones, geo, statewide=None, split=None, extra_cols=None):
    """Check and write site/data/<code>.json."""
    unit_ids = {u["unit"] for u in units}
    missing = sorted({r[1] for r in harvest_rows} - unit_ids, key=lambda s: (len(s), s))
    if missing:
        print(f"  note: {len(missing)} units have harvest rows but no unit record: {missing[:10]}")
    for r in harvest_rows:
        assert len(r) == len(HARVEST_COLS) + len(extra_cols or []), r
        assert r[4] >= 0 and r[3] >= 0, r
    data = {
        "state": code,
        "built": date.today().isoformat(),
        "config": config,
        "harvest": {"cols": HARVEST_COLS + list(extra_cols or []), "rows": harvest_rows},
        "units": units,
        "zones": zones,
        "statewide": statewide or [],
        "geo": geo,
        "split": split,
    }
    os.makedirs(SITE_DATA, exist_ok=True)
    path = os.path.join(SITE_DATA, code + ".json")
    with open(path, "w") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    print(f"  wrote {os.path.relpath(path, ROOT)}: {len(harvest_rows)} harvest rows, {len(units)} units, "
          f"{len(zones)} zones, {os.path.getsize(path) // 1024} KB")
    return path


def get_text(url, tries=4):
    """GET a URL and return its text, retrying on network hiccups."""
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "elk-planner data build"})
            with urllib.request.urlopen(req, timeout=180) as r:
                return r.read().decode("utf-8", "ignore")
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(3 * (i + 1))


def html_table(page, table_id):
    """Header names and rows (lists of cell text) of the HTML table with the given id."""
    import html as _html
    import re as _re
    t = page[page.find('id="%s"' % table_id):]
    t = t[:t.find("</table>")]
    clean = lambda c: _html.unescape(_re.sub(r"<[^>]+>", "", c)).strip()
    head = [clean(h) for h in _re.findall(r"<th[^>]*>(.*?)</th>", t, _re.S)]
    rows = [[clean(c) for c in _re.findall(r"<td[^>]*>(.*?)</td>", r, _re.S)] for r in _re.findall(r"<tr[^>]*>(.*?)</tr>", t, _re.S)]
    return head, [r for r in rows if r]
