"""USGS "Ungulate Migrations of the Western United States" (Corridor Mapping Team, volumes 1–6 and
any later volume) laid over each planner's units.

For every planner file site/data/<st>-<species>.json this writes two more files:

  <st>-<species>-migration.json      herds that use the state, and per unit: the herds in it and the
                                     share of the unit that is winter range, corridor or stopover
  <st>-<species>-migration-map.json  the herds' winter ranges, corridors and stopovers as GeoJSON,
                                     for the satellite map on unit pages

Only elk and mule deer are used (a deer planner gets the mule deer herds). Routes drawn as lines
(single animals' tracks) are left out; corridor polygons that a volume names "migration routes"
(as volume 5 does for the Owyhee elk herds) count as corridors.

The data comes as one zip per volume from ScienceBase. Downloads are cached in pipeline/.cache/usgs/.
If ScienceBase can't be reached, the existing migration files are left as they are.
"""
import io
import json
import os
import re
import shutil
import urllib.request
import warnings
import zipfile
from datetime import date

import pyproj
import shapefile
from shapely import force_2d, make_valid
from shapely.geometry import box, mapping, shape
from shapely.ops import transform, unary_union

from common import CACHE, ROOT, SITE_DATA, get_json, planner_files, round_coords

SB = "https://www.sciencebase.gov/catalog"
# Data-release items for each volume. New volumes are also found by a ScienceBase search (find_volumes).
VOLUMES = {
    1: "5f80c88d82cebef40f0fefc5",
    2: "61fd7f6ed34e622189cf3fb9",
    3: "63598d30d34ebe442503eb3f",
    4: "651f150bd34e44db0e2dd484",
    5: "6729962bd34e338a476a38ef",
    6: "68dbf660d4be0204610b5ed7",
}
USGS_DIR = os.path.join(CACHE, "usgs")

# Which species each planner takes from the USGS files.
SPECIES_FOR = {"elk": "elk", "deer": "muledeer", "mule-deer": "muledeer"}
STATE_NAMES = {"AZ": "Arizona", "CA": "California", "CO": "Colorado", "ID": "Idaho", "MT": "Montana", "NM": "New Mexico",
               "NV": "Nevada", "OR": "Oregon", "UT": "Utah", "WA": "Washington", "WY": "Wyoming"}
# Herd names as the reports write them, where splitting the file name's CamelCase isn't enough.
HERD_NAMES = {
    "pendoreille": "Pend Oreille", "wenatchee": "Wenatchee Mountains", "bruneaudiamond": "Bruneau–Diamond A Desert",
    "insidedesert": "Inside Desert", "ypdesert": "YP Desert", "southwallowas": "South Wallowas",
    "southeast": "Southeast", "northblues": "North Blues", "midcolumbia": "Mid-Columbia",
}
TYPES = (("winter", r"winter ?ranges?"), ("stopover", r"stop ?overs?"), ("corridor", r"corridors?"),
         ("corridor", r"(migration)?routes?"))
LEVELS = {"low": 1, "1 individual": 1, "one individual": 1, "medium": 2, "moderate": 2, "high": 3, "very high": 3}
MIN_KM2 = 1.0           # a herd "uses" a unit when its mapped habitat covers at least this much of it
SIMPLIFY_DEG = 0.0006   # map layer: about 50 m


def find_volumes():
    """Known volumes plus any newer ones that ScienceBase lists under the same title."""
    vols = dict(VOLUMES)
    try:
        d = get_json(SB + "/items", {"q": "Ungulate Migrations of the Western United States", "format": "json",
                                      "max": 50, "fields": "title"})
        for it in d.get("items", []):
            m = re.fullmatch(r"Ungulate Migrations of the Western United States, Volume (\d+)", it["title"].strip())
            if m and int(m.group(1)) not in vols:
                vols[int(m.group(1))] = it["id"]
    except Exception as e:  # the known list is enough to build
        print("  note: ScienceBase search failed, using the known volumes:", e)
    return dict(sorted(vols.items()))


def download(vol, item):
    """The volume's complete zip, cached. Returns its path."""
    meta = get_json(f"{SB}/item/{item}", {"format": "json", "fields": "title,files"})
    zips = [f for f in meta.get("files", []) if f["name"].lower().endswith(".zip")]
    if not zips:
        raise RuntimeError(f"volume {vol}: no zip on ScienceBase item {item}")
    f = max(zips, key=lambda f: f.get("size") or 0)
    os.makedirs(USGS_DIR, exist_ok=True)
    path = os.path.join(USGS_DIR, f"v{vol}-{item}-{f['name']}")
    if os.path.exists(path) and os.path.getsize(path) == f.get("size"):
        return path
    print(f"  downloading volume {vol}: {f['name']} ({(f.get('size') or 0) // 2**20} MB)")
    req = urllib.request.Request(f["url"], headers={"User-Agent": "elk-planner data build"})
    tmp = path + ".part"
    for i in range(3):
        try:
            with urllib.request.urlopen(req, timeout=600) as r, open(tmp, "wb") as out:
                shutil.copyfileobj(r, out, 1 << 20)
            break
        except Exception:
            if i == 2:
                raise
    if f.get("size") and os.path.getsize(tmp) != f["size"]:
        raise RuntimeError(f"volume {vol}: download was cut short")
    os.replace(tmp, path)
    return path


def shapefiles(zpath):
    """Every shapefile in a volume zip (zips inside it included), as (name, opener)."""
    def walk(z):
        names = z.namelist()
        low = {n.lower(): n for n in names}
        for n in names:
            if n.lower().endswith(".zip"):
                yield from walk(zipfile.ZipFile(io.BytesIO(z.read(n))))
            elif n.lower().endswith(".shp"):
                base = n[:-4]
                parts = {}
                for ext in ("dbf", "shx", "prj"):
                    k = (base + "." + ext).lower()
                    if k in low:
                        parts[ext] = low[k]
                if len(parts) == 3:
                    yield base.rsplit("/", 1)[-1], (lambda z=z, n=n, p=parts: (z.read(n), {e: z.read(v) for e, v in p.items()}))
    yield from walk(zipfile.ZipFile(zpath))


def parse_name(fn, rec):
    """Species, map type, herd and the herd's home states from the file name and its attribute table."""
    toks = re.split(r"[_\s]+", fn)
    low = fn.lower()
    sp_field = str(rec.get("Species", "")).lower().replace(" ", "")
    if sp_field in ("elk",) or re.search(r"(^|_)elk(_|$)", low):
        species = "elk"
    elif sp_field in ("muledeer",) or re.search(r"(^|_)(muledeer|deer)(_|$)", low):
        species = "muledeer"
    else:
        return None
    kind = None
    for k, pat in TYPES:
        if any(re.fullmatch(pat, t, re.I) for t in toks) or re.search(r"_" + pat.replace(" ?", "") + r"(_|$)", low):
            kind = k
            break
    if not kind:
        return None   # annual ranges and anything else
    states = [t for t in toks if re.fullmatch(r"(?:[A-Z]{2})+", t) and all(t[i:i + 2] in STATE_NAMES for i in range(0, len(t), 2))]
    homes = [t[i:i + 2] for t in states[:1] for i in range(0, len(t), 2)]
    herd = str(rec.get("Herd") or "").strip()
    if not herd:
        skip = re.compile(r"(?i)^(elk|muledeer|deer|ver\d+|\d{4}|migration|" + "|".join(p for _, p in TYPES) + ")$")
        herd = "".join(t for t in toks if t not in states and not skip.fullmatch(t))
    key = re.sub(r"(mtns|mnts|mountains?|herd|population)$", "", re.sub(r"[^a-z]", "", herd.lower())) or herd.lower()
    name = HERD_NAMES.get(key) or re.sub(r"(?<=[a-z])(?=[A-Z])", " ", herd).replace("-", "–").strip()
    return {"species": species, "kind": kind, "key": key, "name": name, "homes": homes}


# Wyoming's mule deer corridors that WGFD has designated are published by WGFD itself (USGS's Wyoming files are
# mostly individual routes drawn as lines). Upper Wind River is left to USGS volume 6, which maps it too.
WGFD_GIS = "https://services6.arcgis.com/cWzdqIyxbijuhPLw/ArcGIS/rest/services/"
WGFD_HERDS = {"Baggs": "Baggs", "PlatteValley": "Platte Valley", "Sublette": "Sublette"}
WGFD_PARTS = (("HighUseCorridor", "corridor", 3), ("MediumUseCorridor", "corridor", 2), ("WGFDCorridor", "corridor", 1),
              ("CorridorStopoverAreas", "stopover", None))
WGFD_URL = "https://wgfd.wyo.gov/habitat/migration"


def wgfd_layers(areas):
    """WGFD's designated mule deer corridors (high and medium use, the designated corridor and stopovers) as layers."""
    from common import arcgis_query, cached
    if "wy" not in areas:
        return []
    out = []
    for key, name in WGFD_HERDS.items():
        for part, kind, level in WGFD_PARTS:
            svc = f"MuleDeerMigration{key}{part}"
            try:
                feats = cached("wgfd_mig_" + svc, lambda svc=svc: arcgis_query(WGFD_GIS + svc + "/FeatureServer/0/query", out_fields="OBJECTID",
                                                                                f="geojson", outSR=4326, maxAllowableOffset=0.0005, geometryPrecision=5))
            except Exception as e:
                print(f"  note: WGFD {svc} not read: {e}")
                continue
            for f in feats:
                if not f.get("geometry"):
                    continue
                g = make_valid(force_2d(shape(f["geometry"]))).buffer(0)
                if g.is_empty:
                    continue
                out.append({"species": "muledeer", "kind": kind, "key": "wgfd" + key.lower(), "name": name, "homes": ["WY"],
                            "vol": 0, "item": None, "source": "WGFD", "url": WGFD_URL, "file": svc, "level": level, "geom": g})
    return out


def level_of(rec):
    for f in ("Level", "Use", "Contour", "level", "use"):
        v = str(rec.get(f, "")).strip().lower()
        if v in LEVELS:
            return LEVELS[v]
    return 1


def read_layers(vols, areas):
    """Every elk and mule deer winter range, stopover and corridor polygon that touches one of the
    areas ({state: lon/lat geometry}). Returns a list of dicts with lon/lat geometry."""
    out = []
    for vol, (item, zpath) in vols.items():
        for fn, opener in shapefiles(zpath):
            if not re.search(r"(?i)elk|deer", fn) or re.search(r"(?i)white|blacktail", fn):
                continue
            try:
                shp, parts = opener()
                warnings.simplefilter("ignore")
                r = shapefile.Reader(shp=io.BytesIO(shp), dbf=io.BytesIO(parts["dbf"]), shx=io.BytesIO(parts["shx"]), encoding="latin1")
                if not r.shapeTypeName.startswith("POLYGON") or not len(r):
                    continue
                fields = [f[0] for f in r.fields[1:]]
                recs = [dict(zip(fields, x)) for x in r.records()]
                info = parse_name(fn, recs[0])
                if not info:
                    continue
                to_ll = pyproj.Transformer.from_crs(pyproj.CRS.from_wkt(parts["prj"].decode("latin1")), 4326, always_xy=True).transform
                x0, y0, x1, y1 = r.bbox
                xs, ys = to_ll([x0, x1, x0, x1], [y0, y0, y1, y1])
                bb = box(min(xs), min(ys), max(xs), max(ys))
                touch = [st for st, g in areas.items() if bb.intersects(g)]
                if not touch:
                    continue
                for rec, s in zip(recs, r.shapes()):
                    if not s.points:
                        continue
                    g = make_valid(transform(to_ll, force_2d(shape(s.__geo_interface__)))).buffer(0)
                    if g.is_empty or not any(g.intersects(areas[st]) for st in touch):
                        continue
                    out.append(dict(info, vol=vol, item=item, file=fn, level=level_of(rec) if info["kind"] == "corridor" else None, geom=g))
            except Exception as e:
                print(f"  note: skipped {fn} (volume {vol}): {e}")
    return out


def build_one(path, layers, vols):
    code = os.path.basename(path)[:-5]
    with open(path) as f:
        d = json.load(f)
    C = d["config"]
    sp = SPECIES_FOR.get(C.get("species", {}).get("key", "elk"))
    if not sp:
        return
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    units = [(f["properties"]["unit"], make_valid(shape(f["geometry"])).buffer(0)) for f in d["geo"]["features"]]
    state = unary_union([g for _, g in units])
    mine = [l for l in layers if l["species"] == sp and l["geom"].intersects(state)]
    # The same herd mapped in two volumes (Washington's Wenatchee mule deer, volumes 3 and 4): use the newer.
    newest = {}
    for l in mine:
        newest[l["key"]] = max(newest.get(l["key"], 0), l["vol"])
    mine = [l for l in mine if l["vol"] == newest[l["key"]]]
    keys = sorted({l["key"] for l in mine}, key=lambda k: next(l["name"] for l in mine if l["key"] == k))
    herds = []
    for k in keys:
        ls = [l for l in mine if l["key"] == k]
        l0 = ls[0]
        herds.append({"key": k, "name": l0["name"], "homes": [STATE_NAMES.get(h, h) for h in l0["homes"]],
                      "volume": l0["vol"], "url": l0.get("url") or f"{SB}/item/{l0['item']}",
                      **({"source": l0["source"]} if l0.get("source") else {}),
                      "kinds": sorted({l["kind"] for l in ls}, key=["winter", "corridor", "stopover"].index)})
    hidx = {h["key"]: i for i, h in enumerate(herds)}
    # Merged habitat per herd and kind, in metres (EPSG:5070) for areas.
    merged = {}
    for l in mine:
        merged.setdefault((l["key"], l["kind"]), []).append(transform(to_m, l["geom"]))
    merged = {k: unary_union(v).buffer(0) for k, v in merged.items()}
    by_kind = {kind: unary_union([g for (h, k2), g in merged.items() if k2 == kind]) for kind in ("winter", "corridor", "stopover")}
    high = unary_union([transform(to_m, l["geom"]) for l in mine if l["kind"] == "corridor" and (l["level"] or 1) >= 3]) if mine else None
    wc = unary_union([by_kind["winter"], by_kind["corridor"]]) if mine else None
    any_ = unary_union(list(by_kind.values())) if mine else None
    out_units = {}
    for u, g in units:
        gm = make_valid(transform(to_m, g)).buffer(0)
        A = gm.area
        if not A or not mine or not gm.intersects(any_):
            continue
        rows = []
        for h in herds:
            sh = {}
            for kind in h["kinds"]:
                x = merged.get((h["key"], kind))
                a = gm.intersection(x).area if x is not None and gm.intersects(x) else 0
                if a:
                    sh[kind] = a
            if sum(sh.values()) / 1e6 >= MIN_KM2:
                rows.append({"h": hidx[h["key"]], **{k[0]: round(v / A, 4) for k, v in sh.items()}})
        if not rows:
            continue
        share = lambda x: round(gm.intersection(x).area / A, 4) if x is not None and not x.is_empty and gm.intersects(x) else 0
        out_units[u] = {"herds": sorted(rows, key=lambda r: -(r.get("w", 0) + r.get("c", 0) + r.get("s", 0))),
                        "winter": share(by_kind["winter"]), "corridor": share(by_kind["corridor"]),
                        "high": share(high), "stopover": share(by_kind["stopover"]), "wc": share(wc)}
    used = sorted({r["h"] for x in out_units.values() for r in x["herds"]})
    keep = {i: n for n, i in enumerate(used)}
    herds = [herds[i] for i in used]
    for x in out_units.values():
        for r in x["herds"]:
            r["h"] = keep[r["h"]]
    hidx = {h["key"]: i for i, h in enumerate(herds)}
    summary = {"built": date.today().isoformat(), "species": "elk" if sp == "elk" else "mule deer",
               "volumes": {str(v): f"{SB}/item/{i}" for v, (i, _) in vols.items()},
               "minKm2": MIN_KM2, "herds": herds, "units": out_units}
    # Map layer: each herd's habitat near the state, simplified.
    clip = box(*state.buffer(0.6).bounds)
    feats = []
    order = {"winter": 0, "corridor": 1, "stopover": 2}   # drawn in this order: stopovers on top
    for l in sorted((l for l in mine if l["key"] in hidx), key=lambda l: (order[l["kind"]], l["level"] or 0)):
        g = l["geom"].intersection(clip).simplify(SIMPLIFY_DEG, preserve_topology=True)
        g = g.buffer(0)
        if g.is_empty or g.area < 1e-7:
            continue
        props = {"h": hidx[l["key"]], "t": l["kind"]}
        if l["kind"] == "corridor":
            props["l"] = l["level"] or 1
        geo = mapping(g)
        feats.append({"type": "Feature", "properties": props,
                      "geometry": {"type": geo["type"], "coordinates": round_coords(json.loads(json.dumps(geo["coordinates"])), 4)}})
    write(code + "-migration", summary)
    write(code + "-migration-map", {"type": "FeatureCollection", "features": feats})
    print(f"  {code}: {len(herds)} herds ({', '.join(h['name'] for h in herds)}), {len(out_units)} {C['unitsWord']} with migration habitat")


def write(name, data):
    path = os.path.join(SITE_DATA, name + ".json")
    with open(path, "w") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    print(f"  wrote {os.path.relpath(path, ROOT)}: {os.path.getsize(path) // 1024} KB")


def build(codes=None):
    """Rebuild the migration files for the planners of the given states (all if None)."""
    print("USGS ungulate migrations")
    paths = [p for p in planner_files() if not codes or os.path.basename(p)[:2] in codes]
    vols = {v: (item, download(v, item)) for v, item in find_volumes().items()}
    areas = {}
    for p in paths:
        with open(p) as f:
            g = json.load(f)["geo"]
        areas[os.path.basename(p)[:2]] = unary_union([make_valid(shape(f["geometry"])).buffer(0) for f in g["features"]]).buffer(0.01)
    layers = read_layers(vols, areas)
    layers += wgfd_layers(areas)
    print(f"  {len(layers)} elk and mule deer polygons touch {', '.join(sorted(areas))}")
    for p in paths:
        build_one(p, layers, vols)


if __name__ == "__main__":
    import sys
    build(sys.argv[1:] or None)
