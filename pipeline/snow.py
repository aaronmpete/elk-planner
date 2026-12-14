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
SOURCE = ("NOAA National Weather Service SNODAS snow depth (NSIDC data set G02158), every second day "
          "from September through December")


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
    ss, ds = [], []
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
    if len(ss) < 5:
        return None
    out = {"s": int(round(pct(ss, 50) * 100)), "sl": int(round(pct(ss, 20) * 100)), "sh": int(round(pct(ss, 80) * 100)),
           "d": round(pct(ds, 50) / 25.4, 1), "dh": round(pct(ds, 80) / 25.4, 1), "n": len(ss)}
    if part:
        out["part"] = True
    return out


def daily_for(cellsets, all_days):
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
                v = a[idx]
                v = v[(v >= 0) & (v < 30000)]
                if len(v) < max(1, 0.5 * len(idx)):
                    continue
                out[k][u].setdefault(d.year, []).append((d, float((v >= DEEP).mean()), float(v.mean())))
    return out


def weekly(daily):
    out = {}
    for u, byyr in daily.items():
        wk = {}
        for yr, rows in byyr.items():
            for d, s, dep in rows:
                wk.setdefault(week_of(d), {}).setdefault(yr, []).append((s, dep))
        row = {k: [] for k in ("s", "sl", "sh", "d", "dl", "dh")}
        for w in range(WEEKS):
            ys = wk.get(w, {})
            ss = [sum(v[0] for v in r) / len(r) for r in ys.values()]
            ds = [sum(v[1] for v in r) / len(r) for r in ys.values()]
            ok = len(ss) >= 5
            for k, q in (("s", 50), ("sl", 20), ("sh", 80)):
                row[k].append(int(round(pct(ss, q) * 100)) if ok else None)
            for k, q in (("d", 50), ("dl", 20), ("dh", 80)):
                row[k].append(round(pct(ds, q) / 25.4, 1) if ok else None)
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
                for d, s, dep in rows:
                    t = pooled.setdefault(yr, {}).setdefault(d, [0.0, 0.0, 0])
                    t[0] += s * wgt
                    t[1] += dep * wgt
                    t[2] += wgt
        per_year = {yr: [(d, t[0] / t[2], t[1] / t[2]) for d, t in sorted(ds.items())] for yr, ds in pooled.items()}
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
    dailies = daily_for(cellsets, all_days)
    weeklies = {k: weekly(v) for k, v in dailies.items()}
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


if __name__ == "__main__":
    build(sys.argv[1:] or None, force=True)
