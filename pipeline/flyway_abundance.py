"""Week-by-week abundance of ducks and geese at each Flyway Forecast hunting area.

Source: eBird Status and Trends (Cornell Lab of Ornithology), weekly relative abundance rasters at 27 km.
Needs the EBIRDST_KEY access key (ebird.org/st/request), set as a GitHub Actions secret.

For each species, downloads the 52-week median relative abundance raster, averages the 3x3 cells around each
hunting area (about 80 km across), and writes site/data/flyway-abundance.json:
  {"weeks": ["2023-01-04", ...], "species": {"mallar3": "Mallard", ...},
   "areas": {"wa_basin": {"mallar3": [52 values], ...}}}
Run: EBIRDST_KEY=... python pipeline/flyway_abundance.py
"""
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import CACHE, ROOT, SITE_DATA  # noqa: E402

API = "https://st-download.ebird.org/v1"
SPECIES = {
    "mallar3": "Mallard", "norpin": "Northern Pintail", "amewig": "American Wigeon", "gnwtea": "Green-winged Teal",
    "gadwal": "Gadwall", "norsho": "Northern Shoveler", "canvas": "Canvasback", "lessca": "Lesser Scaup",
    "buffle": "Bufflehead", "cangoo": "Canada Goose", "cacgoo1": "Cackling Goose", "snogoo": "Snow Goose",
    "gwfgoo": "Greater White-fronted Goose",
}
GEESE = {"cangoo", "cacgoo1", "snogoo", "gwfgoo"}


def areas():
    src = open(os.path.join(ROOT, "functions", "api", "_flyway.js")).read()
    block = src[src.index("export const AREAS"):src.index("];", src.index("export const AREAS"))]
    return [{"id": m.group(1), "lat": float(m.group(2)), "lon": float(m.group(3))}
            for m in re.finditer(r"id: '(\w+)', lat: ([\d.-]+), lon: ([\d.-]+)(, up: 1)?", block) if not m.group(4)]


def get(url, binary=False, tries=4):
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "elk-planner data build"})
            with urllib.request.urlopen(req, timeout=300) as r:
                b = r.read()
                return b if binary else json.loads(b)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403, 404) or i == tries - 1:
                raise
        except Exception:
            if i == tries - 1:
                raise
        time.sleep(5 * (i + 1))


def main():
    key = os.environ.get("EBIRDST_KEY")
    if not key:
        print("EBIRDST_KEY isn't set; skipping weekly abundance.")
        return
    import numpy as np
    import rasterio
    from rasterio.windows import Window
    from pyproj import Transformer

    os.makedirs(os.path.join(CACHE, "ebirdst"), exist_ok=True)
    A = areas()
    out = {"source": "eBird Status and Trends, Cornell Lab of Ornithology (weekly relative abundance, 27 km)",
           "species": {}, "geese": sorted(GEESE), "areas": {a["id"]: {} for a in A}, "weeks": None, "version": None}
    version = None
    for code, name in SPECIES.items():
        objs = None
        for v in ([version] if version else [2025, 2024, 2023, 2022]):
            try:
                objs = get(f"{API}/list-obj/{v}/{code}?key={urllib.parse.quote(key)}")
                if objs:
                    version = v
                    break
            except Exception as e:
                print(f"  {code} {v}: {e}", flush=True)
        if not objs:
            print(f"{code}: no data products found", flush=True)
            continue
        cand = [o for o in objs if re.search(r"abundance_median_27km", o) and not re.search(r"seasonal|lower|upper|_max|_mean", o)]
        if not cand:
            print(f"{code}: no weekly 27 km abundance file in", [o for o in objs if "27km" in o][:12], flush=True)
            continue
        obj = sorted(cand, key=len)[0]
        path = os.path.join(CACHE, "ebirdst", os.path.basename(obj))
        if not os.path.exists(path):
            with open(path, "wb") as fh:
                fh.write(get(f"{API}/fetch?objKey={urllib.parse.quote(obj)}&key={urllib.parse.quote(key)}", binary=True))
        with rasterio.open(path) as ds:
            if ds.count < 50:
                print(f"{code}: {obj} has {ds.count} bands, not weekly", flush=True)
                continue
            if out["weeks"] is None:
                d = [x for x in (ds.descriptions or []) if x]
                out["weeks"] = d if len(d) == ds.count else None
            tf = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
            for a in A:
                x, y = tf.transform(a["lon"], a["lat"])
                r, c = ds.index(x, y)
                win = Window(c - 1, r - 1, 3, 3)
                arr = ds.read(window=win, boundless=True, masked=True).astype("float64")
                vals = []
                for b in range(ds.count):
                    band = arr[b]
                    m = float(band.mean()) if band.count() else float("nan")
                    vals.append(None if math.isnan(m) else round(m, 4))
                out["areas"][a["id"]][code] = vals
        out["species"][code] = name
        print(f"{code}: {obj} ok", flush=True)
    out["version"] = version
    if not out["weeks"]:  # weeks are centred on these dates in Status and Trends
        import datetime as dt
        out["weeks"] = [(dt.date(2023, 1, 4) + dt.timedelta(days=7 * i)).isoformat() for i in range(52)]
    path = os.path.join(SITE_DATA, "flyway-abundance.json")
    with open(path, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print("wrote", path, "species:", len(out["species"]), "version:", version)


if __name__ == "__main__":
    main()
