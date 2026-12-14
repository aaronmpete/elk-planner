"""Snow on the ground during the hunts, from NOAA's SNODAS daily snow model (about 1 km, fall 2003 on).

For every planner unit this works out, week by week from September 1 to December 31:
  - the share of the unit with 6 inches or more of snow on the ground, and
  - the unit's average snow depth,
as a typical year (median of all seasons), a low-snow year (20th percentile) and a big-snow year (80th).
Hunts and general seasons with set dates (Idaho, Washington) also get the same figures for their own dates.

The daily grids come from NSIDC's archive (G02158, masked). Each day is about 15 MB, so they are only
downloaded when this step is asked for:

    SNOW=1 python pipeline/build.py            # rebuild snow with everything else
    python pipeline/snow.py                    # just the snow files

Without SNOW=1 the build keeps the snow files already in site/data. Grids are cropped to the West and
kept in pipeline/.cache/snodas (one small .npz per day), so a rerun only fetches days it doesn't have.
"""
import concurrent.futures as cf
import datetime
import gzip
import io
import json
import os
import subprocess
import sys
import tarfile

import numpy as np
import pyproj
import shapely

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from common import ROOT, SITE_DATA, planner_files  # noqa: E402
from land import PER_SPECIES, unit_shapes  # noqa: E402

DIR = os.environ.get("SNODAS_DIR", os.path.join(ROOT, "pipeline", ".cache", "snodas"))
BASE = "https://noaadata.apps.nsidc.org/NOAA/G02158/masked"
FIRST = 2003            # SNODAS starts on 30 Sep 2003
W, E, S, N = -124.9, -104.0, 40.9, 49.1   # crop: WA, OR, ID, MT, WY
RES = 0.008333333333333
DEEP = 152              # 6 inches, in mm
STEP = 2                # every second day is plenty for weekly figures
WEEKS = 18              # Sep 1 + 7k
DEM = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage"
SOURCE = ("NOAA National Weather Service SNODAS snow depth (NSIDC data set G02158), every second day "
          "from September through December; elevation from USGS 3DEP")


def _hdr(txt):
    h = {}
    for line in txt.splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            h[k.strip().lower()] = v.strip()
    return h


def _fetch_day(d):
    out = os.path.join(DIR, f"{d:%Y%m%d}.npz")
    if os.path.exists(out):
        return d, "have"
    url = f"{BASE}/{d:%Y}/{d:%m_%b}/SNODAS_{d:%Y%m%d}.tar"
    r = subprocess.run(["curl", "-sf", "--retry", "3", url], capture_output=True)
    if r.returncode or not r.stdout:
        return d, "missing"
    t = tarfile.open(fileobj=io.BytesIO(r.stdout))
    names = t.getnames()
    dat = [n for n in names if "11036" in n and n.endswith(".dat.gz")]
    txt = [n for n in names if "11036" in n and n.endswith(".txt.gz")]
    if not dat:
        return d, "no depth grid"
    a = np.frombuffer(gzip.decompress(t.extractfile(dat[0]).read()), dtype=">i2")
    if txt:
        h = _hdr(gzip.decompress(t.extractfile(txt[0]).read()).decode("latin1"))
        nc, nr = int(h["number of columns"]), int(h["number of rows"])
        x0, y1 = float(h["minimum x-axis coordinate"]), float(h["maximum y-axis coordinate"])
    else:
        nc, nr, x0, y1 = 6935, 3351, -124.7337, 52.8754
    a = a.reshape(nr, nc)
    c0, r0 = int(round((W - x0) / RES)), int(round((y1 - N) / RES))
    nw, nh = int(round((E - W) / RES)), int(round((N - S) / RES))
    crop = np.full((nh, nw), -9999, dtype=np.int16)
    cs, rs = max(c0, 0), max(r0, 0)
    sub = a[rs:r0 + nh, cs:c0 + nw]
    crop[rs - r0:rs - r0 + sub.shape[0], cs - c0:cs - c0 + sub.shape[1]] = sub
    tmp = out[:-4] + ".part.npz"
    np.savez_compressed(tmp, d=crop)
    os.replace(tmp, out)
    return d, "ok"


def days(last):
    out = []
    for y in range(FIRST, last + 1):
        d = datetime.date(y, 9, 1)
        while d <= datetime.date(y, 12, 31):
            out.append(d)
            d += datetime.timedelta(days=STEP)
    return out


def fetch(last):
    os.makedirs(DIR, exist_ok=True)
    want = days(last)
    with cf.ThreadPoolExecutor(4) as ex:
        bad = [(d, s) for d, s in ex.map(_fetch_day, want) if s not in ("ok", "have")]
    if bad:
        print(f"  {len(bad)} of {len(want)} days not in the archive (e.g. {bad[0][0]}: {bad[0][1]})")


def dem():
    """USGS 3DEP elevation (m) on the same grid as the snow crop: fetched at twice the resolution in 32 tiles,
    then averaged 2x2. Kept in the cache folder."""
    path = os.path.join(DIR, "dem.npz")
    if os.path.exists(path):
        return np.load(path)["e"]
    nw, nh = int(round((E - W) / RES)), int(round((N - S) / RES))
    NX, NY = 8, 4
    pw, ph = 2 * nw // NX, 2 * nh // NY
    import tifffile
    full = np.full((2 * nh, 2 * nw), np.nan, dtype=np.float32)

    def tile(ij):
        i, j = ij
        w, e = W + (E - W) * i / NX, W + (E - W) * (i + 1) / NX
        n, s_ = N - (N - S) * j / NY, N - (N - S) * (j + 1) / NY
        url = (f"{DEM}?bbox={w},{s_},{e},{n}&bboxSR=4326&imageSR=4326&size={pw},{ph}&format=tiff&pixelType=F32"
               "&noData=-9999&interpolation=RSP_BilinearInterpolation&f=image")
        for _ in range(4):
            r = subprocess.run(["curl", "-sf", "-m", "180", url], capture_output=True)
            if r.stdout[:2] in (b"II", b"MM"):
                return ij, tifffile.imread(io.BytesIO(r.stdout))
        raise RuntimeError(f"elevation tile {ij} not reached")
    with cf.ThreadPoolExecutor(4) as ex:
        for (i, j), a in ex.map(tile, [(i, j) for j in range(NY) for i in range(NX)]):
            full[j * ph:(j + 1) * ph, i * pw:(i + 1) * pw] = a
    full[full < -500] = np.nan
    e = np.nanmean(full.reshape(nh, 2, nw, 2), axis=(1, 3)).astype(np.float32)
    os.makedirs(DIR, exist_ok=True)
    np.savez_compressed(path, e=e)
    return e


def bands_of(cells, elev):
    """Split each unit's cells into its lower, middle and upper third by elevation (units of 9+ cells)."""
    out = {}
    for u, idx in cells.items():
        z = elev[idx]
        if len(idx) < 9 or np.isnan(z).mean() > 0.2:
            out[u] = None
            continue
        z = np.where(np.isnan(z), np.nanmedian(z), z)
        order = np.argsort(z, kind="stable")
        lab = np.empty(len(idx), dtype=np.int8)
        for b, part in enumerate(np.array_split(order, 3)):
            lab[part] = b
        ft = [[int(round(z[lab == b].min() * 3.28084 / 100) * 100), int(round(z[lab == b].max() * 3.28084 / 100) * 100)] for b in range(3)]
        out[u] = (lab, ft)
    return out


def grid_xy():
    nw, nh = int(round((E - W) / RES)), int(round((N - S) / RES))
    lon = W + (np.arange(nw) + 0.5) * RES
    lat = N - (np.arange(nh) + 0.5) * RES
    LON, LAT = np.meshgrid(lon, lat)
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True)
    x, y = to_m.transform(LON.ravel(), LAT.ravel())
    return np.asarray(x), np.asarray(y), (nh, nw)


def unit_cells(shapes, x, y):
    """Flat grid indices of the cells whose centres fall in each unit (nearest cell for a tiny unit)."""
    out = {}
    for u, g in shapes:
        if g.is_empty:
            continue
        x0, y0, x1, y1 = g.bounds
        cand = np.nonzero((x >= x0) & (x <= x1) & (y >= y0) & (y <= y1))[0]
        idx = cand[shapely.contains_xy(g, x[cand], y[cand])] if len(cand) else cand
        if not len(idx):
            c = g.representative_point()
            idx = np.array([int(np.argmin((x - c.x) ** 2 + (y - c.y) ** 2))])
        out[u] = idx
    return out


def week_of(d):
    return min((d - datetime.date(d.year, 9, 1)).days // 7, WEEKS - 1)


def pct(a, q):
    a = [v for v in a if v is not None]
    return float(np.percentile(a, q)) if a else None


def _season_figs(per_year, ranges):
    """Typical / low / big-snow year for a set of date ranges. per_year: {year: [(date, share6, depth_mm)]}.
    The season's month-days are laid over every past year; days outside Sep-Dec have no snow figures."""
    part = any(o[5:] < "09-01" or c[:4] != o[:4] for o, c in ranges)
    ss, ds, hs = [], [], []
    for yr, rows in per_year.items():
        pick = []
        for o, c in ranges:
            lo = datetime.date(yr, int(o[5:7]), int(o[8:10]))
            hi = datetime.date(yr + int(c[:4]) - int(o[:4]), int(c[5:7]), int(c[8:10]))
            pick += [r for r in rows if lo <= r[0] <= hi]
        pick = list({r[0]: r for r in pick}.values())   # overlapping seasons count each day once
        if pick:
            ss.append(sum(r[1] for r in pick) / len(pick))
            ds.append(sum(r[2] for r in pick) / len(pick))
            hp = [r[3][2] for r in pick if r[3] and r[3][2] is not None]
            if hp:
                hs.append(sum(hp) / len(hp))
    if len(ss) < 5:
        return None
    out = {"s": int(round(pct(ss, 50) * 100)), "sl": int(round(pct(ss, 20) * 100)), "sh": int(round(pct(ss, 80) * 100)),
           "d": round(pct(ds, 50) / 25.4, 1), "dh": round(pct(ds, 80) / 25.4, 1), "n": len(ss)}
    if len(hs) >= 5:
        out["hs"] = int(round(pct(hs, 50) * 100))
        out["hsh"] = int(round(pct(hs, 80) * 100))
    if part:
        out["part"] = True
    return out


def daily_for(cellsets, bandsets, all_days):
    """Per map, unit and day: share of the unit with 6+ in of snow, and average depth (mm).
    cellsets: {map key: {unit: cell indices}}. Each day's grid is read once for every map."""
    out = {k: {u: {} for u in cells} for k, cells in cellsets.items()}
    for d in all_days:
        p = os.path.join(DIR, f"{d:%Y%m%d}.npz")
        if not os.path.exists(p):
            continue
        try:
            a = np.load(p)["d"].ravel()
        except (OSError, ValueError, EOFError, KeyError):   # a broken download: fetch it again next time
            os.remove(p)
            continue
        for k, cells in cellsets.items():
            for u, idx in cells.items():
                raw = a[idx]
                ok = (raw >= 0) & (raw < 30000)
                if ok.sum() < max(1, 0.5 * len(idx)):
                    continue
                v = raw[ok]
                bs = bd = None
                bnd = bandsets[k].get(u)
                if bnd is not None:
                    lab = bnd[0][ok]
                    bs, bd = [], []
                    for b in range(3):
                        vb = v[lab == b]
                        bs.append(float((vb >= DEEP).mean()) if len(vb) else None)
                        bd.append(float(vb.mean()) if len(vb) else None)
                out[k][u].setdefault(d.year, []).append((d, float((v >= DEEP).mean()), float(v.mean()), bs, bd))
    return out


def weekly(daily, bands):
    out = {}
    for u, byyr in daily.items():
        wk = {}
        for yr, rows in byyr.items():
            for d, s, dep, bs, bd in rows:
                wk.setdefault(week_of(d), {}).setdefault(yr, []).append((s, dep, bs, bd))
        row = {k: [] for k in ("s", "sl", "sh", "d", "dl", "dh")}
        bnd = bands.get(u)
        bs_ = [[] for _ in range(3)] if bnd else None
        bd_ = [[] for _ in range(3)] if bnd else None
        mean = lambda xs: sum(xs) / len(xs) if xs else None
        for w in range(WEEKS):
            ys = wk.get(w, {})
            ss = [mean([v[0] for v in r]) for r in ys.values()]
            ds = [mean([v[1] for v in r]) for r in ys.values()]
            ok = len(ss) >= 5
            for k, q in (("s", 50), ("sl", 20), ("sh", 80)):
                row[k].append(int(round(pct(ss, q) * 100)) if ok else None)
            for k, q in (("d", 50), ("dl", 20), ("dh", 80)):
                row[k].append(round(pct(ds, q) / 25.4, 1) if ok else None)
            if bnd:
                for b in range(3):
                    sb = [mean([v[2][b] for v in r if v[2] and v[2][b] is not None]) for r in ys.values()]
                    db = [mean([v[3][b] for v in r if v[3] and v[3][b] is not None]) for r in ys.values()]
                    sb, db = [x for x in sb if x is not None], [x for x in db if x is not None]
                    bs_[b].append(int(round(pct(sb, 50) * 100)) if len(sb) >= 5 else None)
                    bd_[b].append(round(pct(db, 50) / 25.4, 1) if len(db) >= 5 else None)
        if bnd:
            row["b"] = {"ft": bnd[1], "s": bs_, "d": bd_}
        out[u] = row
    return out


def seasons(cells, daily, regs):
    hunts, gen = {}, {}
    if not regs:
        return hunts, gen
    for hk, h in (regs.get("hunts") or {}).items():
        rng = [tuple(r) for r in (h.get("dates") or []) if len(r) == 2 and r[0] and r[1]]
        hu = [u for u in (h.get("units") or []) if u in daily]
        if not rng or not hu:
            continue
        pooled = {}   # the hunt's units together, each weighted by its size
        for u in hu:
            wgt = len(cells[u])
            for yr, rows in daily[u].items():
                for d, s, dep, bs, _ in rows:
                    t = pooled.setdefault(yr, {}).setdefault(d, [0.0, 0.0, 0, 0.0, 0])
                    t[0] += s * wgt
                    t[1] += dep * wgt
                    t[2] += wgt
                    if bs and bs[2] is not None:
                        t[3] += bs[2] * wgt
                        t[4] += wgt
        per_year = {yr: [(d, t[0] / t[2], t[1] / t[2], [None, None, t[3] / t[4]] if t[4] else None) for d, t in sorted(ds.items())]
                    for yr, ds in pooled.items()}
        f = _season_figs(per_year, rng)
        if f:
            hunts[hk] = f
    for u, ru in (regs.get("units") or {}).items():
        if u not in daily:
            continue
        byw = {}
        for g in ru.get("general") or []:
            if g.get("open") and g.get("close"):
                byw.setdefault(g.get("w") or "", set()).add((g["open"], g["close"]))
        for w, rng in byw.items():
            rng = sorted(rng)
            f = _season_figs(daily[u], rng)
            if f:
                f["dates"] = [list(r) for r in rng]
                gen.setdefault(u, {})[w] = f
    return hunts, gen


# Colours for the map layer: typical snow depth that week, in inches (RGBA).
MAP_CLASSES = [(1, (215, 233, 250, 150)), (6, (150, 196, 240, 165)), (12, (70, 140, 220, 180)), (24, (25, 80, 175, 195))]


def snow_map(last, years):
    """One transparent PNG per week for the whole West: the typical snow depth in each ~1 km square that week
    (the median of every season's weekly average). Rows are resampled to Web Mercator so Leaflet lays them on true."""
    from PIL import Image
    out_dir = os.path.join(SITE_DATA, "snowmap")
    os.makedirs(out_dir, exist_ok=True)
    nw, nh = int(round((E - W) / RES)), int(round((N - S) / RES))
    merc = lambda lat: np.log(np.tan(np.pi / 4 + np.radians(lat) / 2))
    y0, y1 = merc(N), merc(S)
    rows = np.linspace(y0, y1, nh, endpoint=False) + (y1 - y0) / nh / 2
    lat = np.degrees(2 * np.arctan(np.exp(rows)) - np.pi / 2)
    src = np.clip(((N - lat) / RES).astype(int), 0, nh - 1)
    by_week = {}
    for d in days(last):
        by_week.setdefault(week_of(d), {}).setdefault(d.year, []).append(d)
    for w in range(WEEKS):
        stack = []
        for yr, ds in sorted(by_week.get(w, {}).items()):
            tot = np.zeros(nh * nw, dtype=np.float32)
            n = np.zeros(nh * nw, dtype=np.int16)
            for d in ds:
                pth = os.path.join(DIR, f"{d:%Y%m%d}.npz")
                if not os.path.exists(pth):
                    continue
                a = np.load(pth)["d"].ravel()
                good = (a >= 0) & (a < 30000)
                tot[good] += a[good]
                n += good
            stack.append(np.where(n > 0, tot / np.maximum(n, 1), np.nan).astype(np.float32))
        if len(stack) >= 5:
            arr = np.stack(stack)
            ok = np.isfinite(arr).sum(0) >= 5
            depth = np.where(ok, np.nanmedian(arr, axis=0), 0) / 25.4
        else:
            depth = np.zeros(nh * nw)
        depth = np.nan_to_num(depth).reshape(nh, nw)[src]
        img = np.zeros((nh, nw, 4), dtype=np.uint8)
        for lo, rgba in MAP_CLASSES:
            img[depth >= lo] = rgba
        Image.fromarray(img, "RGBA").save(os.path.join(out_dir, f"w{w:02d}.png"))
    meta = {"bounds": [[S, W], [N, E]], "weeks": WEEKS, "start": "09-01", "years": [years[0], years[-1]], "measure": "depth",
            "classes": [[lo, "rgba(%d,%d,%d,%.2f)" % (r, g, b, al / 255)] for lo, (r, g, b, al) in MAP_CLASSES]}
    with open(os.path.join(out_dir, "meta.json"), "w") as f:
        json.dump(meta, f)
    print(f"  map layer: {WEEKS} weekly images")


def build(codes=None, force=False):
    print("Snow (SNODAS)")
    keys = []
    for p in planner_files():
        st = os.path.basename(p)[:2]
        if codes and st not in codes:
            continue
        keys.append((p, st, os.path.basename(p)[:-5]))
    have = all(os.path.exists(os.path.join(SITE_DATA, f"snow-{k}.json")) for _, _, k in keys)
    if have and not force and not os.environ.get("SNOW"):
        print("  keeping the snow files already built (SNOW=1 to rebuild)")
        return
    today = datetime.date.today()
    last = today.year - 1 if today < datetime.date(today.year, 12, 31) else today.year
    fetch(last)
    all_days = [d for d in days(last)]
    years = sorted({d.year for d in all_days if os.path.exists(os.path.join(DIR, f"{d:%Y%m%d}.npz"))})
    x, y, shape = grid_xy()
    cellsets = {}
    for p, st, planner in keys:
        key_ = planner if st in PER_SPECIES else st
        if key_ not in cellsets:
            with open(p) as f:
                cellsets[key_] = unit_cells(unit_shapes(key_, json.load(f)), x, y)
    elev = dem().ravel()
    bandsets = {k: bands_of(c, elev) for k, c in cellsets.items()}
    dailies = daily_for(cellsets, bandsets, all_days)
    weeklies = {k: weekly(v, bandsets[k]) for k, v in dailies.items()}
    for p, st, planner in keys:
        key_ = planner if st in PER_SPECIES else st
        cells, daily, units = cellsets[key_], dailies[key_], weeklies[key_]
        rp = os.path.join(SITE_DATA, planner + "-regs.json")
        regs = json.load(open(rp)) if os.path.exists(rp) else None
        hunts, gen = seasons(cells, daily, regs)
        out = {"built": today.isoformat(), "years": [years[0], years[-1]], "start": "09-01", "step": 7,
               "deepIn": 6, "source": SOURCE, "units": units, "hunts": hunts, "general": gen}
        with open(os.path.join(SITE_DATA, f"snow-{planner}.json"), "w") as f:
            json.dump(out, f, separators=(",", ":"))
        print(f"  {planner}: {len(units)} units, {len(hunts)} hunts, {sum(len(v) for v in gen.values())} general seasons")
    snow_map(last, years)


if __name__ == "__main__":
    build(sys.argv[1:] or None, force=True)
