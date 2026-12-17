"""Past seasons for the Flyway Forecast: when the cold came, when ponds froze, and when the big pushes happened.

Source: Open-Meteo historical weather (ERA5 reanalysis), archive-api.open-meteo.com, daily from Sept 2013.
Runs the same math as the page (site/waterfowl/index.html) over every past season:
  - weather severity index for dabblers (threshold 8)
  - shallow-marsh ice (depth 0.5 m, Stefan's law)
  - migration pressure from upstream areas (0-100)
Writes site/data/flyway-history.json. Run: python pipeline/flyway_history.py

The area list is read from functions/api/_flyway.js so there is one list to keep up to date.
"""
import json
import math
import os
import re
import statistics
import sys
import time
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import ROOT, SITE_DATA, get_json  # noqa: E402

ARCHIVE = "https://archive-api.open-meteo.com/v1/archive"
FIRST_SEASON = 2014  # season 2014 = Oct 2014 to Jan 2015
THR = 8
# Open-Meteo counts long requests as several calls, so pull one season (Oct-Jan) per request, pace them, and keep
# finished seasons in the output file so later runs only fetch the newest season.


def areas():
    src = open(os.path.join(ROOT, "functions", "api", "_flyway.js")).read()
    block = src[src.index("export const AREAS"):src.index("];", src.index("export const AREAS"))]
    out = []
    for m in re.finditer(r"id: '(\w+)', lat: ([\d.-]+), lon: ([\d.-]+)(, up: 1)?", block):
        out.append({"id": m.group(1), "lat": float(m.group(2)), "lon": float(m.group(3)), "up": bool(m.group(4))})
    return out


def km(a, b):
    x = (b["lon"] - a["lon"]) * math.cos(math.radians((a["lat"] + b["lat"]) / 2)) * 111
    return math.hypot(x, (b["lat"] - a["lat"]) * 111)


def side(a):
    return "coast" if a["lon"] < (-121.3 if a["lat"] > 46 else -122) else "interior"


def pull(batch, start, end):
    p = {"latitude": ",".join(str(a["lat"]) for a in batch), "longitude": ",".join(str(a["lon"]) for a in batch),
         "start_date": start.isoformat(), "end_date": end.isoformat(),
         "daily": "temperature_2m_mean,temperature_2m_min,snowfall_sum,wind_direction_10m_dominant,wind_speed_10m_max",
         "temperature_unit": "fahrenheit", "wind_speed_unit": "mph", "precipitation_unit": "inch", "timezone": "America/Los_Angeles"}
    for i in range(8):
        try:
            r = get_json(ARCHIVE, p, tries=1)
            return r if isinstance(r, list) else [r]
        except Exception as e:  # rate limits (429) and slow handshakes: wait and try again
            if i == 7:
                raise
            wait = 65 if "429" in str(e) else 20 * (i + 1)
            print(f"  {e}; waiting {wait}s", flush=True)
            time.sleep(wait)


def series(d):
    """Daily arrays with a simple snowpack (new snow settles and melts on warm days)."""
    t = [x if x is not None else 32 for x in d["temperature_2m_mean"]]
    snow, depth = [], 0.0
    for i, sf in enumerate(d["snowfall_sum"]):
        depth = depth * 0.97 + (sf or 0)
        if t[i] > 32:
            depth = max(0.0, depth - 0.12 * (t[i] - 32))
        snow.append(round(depth, 1))
    return {"days": d["time"], "t": t, "sn": snow,
            "wd": [x if x is not None else 180 for x in d["wind_direction_10m_dominant"]],
            "ws": [x if x is not None else 0 for x in d["wind_speed_10m_max"]]}


def wsi(s):
    out, fr, sr = [], 0, 0
    for tf, sn in zip(s["t"], s["sn"]):
        tc = (tf - 32) * 5 / 9
        fr = fr + 1 if tc <= 0 else 0
        sr = sr + 1 if sn >= 1 else 0
        out.append(-tc + fr + sn + sr)
    return out


def marsh_ice(s):
    """Same as the page: 0.5 m of water cools toward the air, then Stefan's law (cm)."""
    tw, h, H = 8.0, 0.0, []  # each series starts Oct 1 with open, cool water
    for i, tf in enumerate(s["t"]):
        ta = (tf - 32) * 5 / 9
        hc = 15 + 1.2 * s["ws"][i]
        tau = 0.5 * 4.18e6 / hc / 86400
        a2 = (1.4 if s["sn"][i] > 2 else 2.2) ** 2
        if h <= 0:
            tw += (ta - tw) * (1 - math.exp(-1 / tau))
            if tw <= 0.3 and ta < 0:
                h, tw = math.sqrt(a2 * -ta), 0.0
            else:
                tw = max(tw, 0.0)
        elif ta < 0:
            h = math.sqrt(h * h + a2 * -ta)
        else:
            h -= 0.6 * ta
            if h <= 0:
                h, tw = 0.0, 0.5
        H.append(h)
    return H


def season_of(day):
    y, m = int(day[:4]), int(day[5:7])
    return y if m >= 9 else y - 1 if m <= 2 else None


def run_season(A, S, hunt):
    """One season's daily arrays for every area -> per hunting area: dates, push days, freeze."""
    days = S[A[0]["id"]]["days"]
    W = {k: wsi(v) for k, v in S.items()}
    res = {}
    for t in hunt:
        ups = [(u, math.exp(-km(t, u) / 500)) for u in A if u["lat"] > t["lat"] + 0.8 and abs(u["lon"] - t["lon"]) < 8.5 and side(u) == side(t)]
        s, ice = S[t["id"]], marsh_ice(S[t["id"]])
        prev = {u["id"]: 0 for u, _ in ups}
        z = {"push": [], "wsi8": None, "marsh": None, "frozen": 0, "low": 99}
        sw = sum(w for _, w in ups)
        for i, d in enumerate(days):
            push = 0.0
            for u, w in ups:
                v = W[u["id"]][i]
                push += w * min(max((v - THR) / 8, 0), 1.5) * math.exp(-prev[u["id"]] / 5)
                if v > THR:
                    prev[u["id"]] += 1
            push = push / sw if sw else 0
            nc = max(0.0, math.cos(math.radians(s["wd"][i]))) * min(1.0, s["ws"][i] / 15)
            still = 1.0 if ice[i] <= 0 else 0.6 if ice[i] < 2.5 else 0.0
            score = round(min(max(push * 1.6 * 0.85 + nc * 0.18 * min(1, push * 4), 0), 1) * (0.35 + 0.65 * still) * 100)
            if score >= 60:
                z["push"].append([d, score])
            if z["wsi8"] is None and W[t["id"]][i] >= THR:
                z["wsi8"] = d
            if ice[i] >= 2.5:
                z["frozen"] += 1
                z["marsh"] = z["marsh"] or d
            z["low"] = min(z["low"], round(s["t"][i]))
        res[t["id"]] = {"wsi8": z["wsi8"], "marsh": z["marsh"], "frozen": z["frozen"], "low": z["low"],
                        "pushes": len(z["push"]), "push_days": [d for d, _ in z["push"]],
                        "top": sorted(z["push"], key=lambda x: -x[1])[:5]}
    return res


def save(path, hunt, raw, cur, last_ok):
    def doy(d):  # days since Oct 1 of that season
        x = datetime.strptime(d, "%Y-%m-%d").date()
        return (x - date(x.year if x.month >= 10 else x.year - 1, 10, 1)).days

    out = {"source": "Open-Meteo historical weather (ERA5)", "through": last_ok.isoformat(), "threshold": THR,
           "window": "Oct 1 to Jan 31", "areas": {}, "raw": raw}
    for t in hunt:
        done = {k: v[t["id"]] for k, v in raw.items() if t["id"] in v and int(k) < cur}
        weeks = [0] * 18  # push days by week from Oct 1
        for z in done.values():
            for d in z["push_days"]:
                weeks[min(17, doy(d) // 7)] += 1

        def med(vals):
            vals = [v for v in vals if v is not None]
            return round(statistics.median(vals)) if vals else None
        out["areas"][t["id"]] = {
            "seasons": {k: {kk: vv for kk, vv in z.items() if kk != "push_days"} for k, z in ((k, v[t["id"]]) for k, v in raw.items() if t["id"] in v)},
            "median": {"wsi8": med([doy(z["wsi8"]) if z["wsi8"] else None for z in done.values()]),
                       "marsh": med([doy(z["marsh"]) if z["marsh"] else None for z in done.values()]),
                       "first_push": med([doy(z["push_days"][0]) if z["push_days"] else None for z in done.values()]),
                       "frozen": med([z["frozen"] for z in done.values()]),
                       "froze_share": round(sum(1 for z in done.values() if z["marsh"]) / len(done), 2) if done else None},
            "push_weeks": weeks, "n_seasons": len(done),
        }
    with open(path, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))


def main():
    A = areas()
    hunt = [a for a in A if not a["up"]]
    path = os.path.join(SITE_DATA, "flyway-history.json")
    old = {}
    if os.path.exists(path):
        try:
            old = json.load(open(path)).get("raw", {})
        except Exception:
            old = {}
    last_ok = date.today() - timedelta(days=6)  # the archive lags by about 5 days
    cur = last_ok.year if last_ok.month >= 10 else last_ok.year - 1
    raw = {}
    for y in range(FIRST_SEASON, cur + 1):
        start, end = date(y, 10, 1), min(date(y + 1, 1, 31), last_ok)
        finished = end == date(y + 1, 1, 31)
        known = old.get(str(y))
        if finished and known and all(t["id"] in known for t in hunt):
            raw[str(y)] = known
            continue
        if end <= start:
            continue
        S = {}
        for i in range(0, len(A), 4):
            batch = A[i:i + 4]
            for a, r in zip(batch, pull(batch, start, end)):
                S[a["id"]] = series(r["daily"])
            time.sleep(4)
        raw[str(y)] = run_season(A, S, hunt)
        print("season", y, "done", "(in progress)" if not finished else "", flush=True)
        save(path, hunt, raw, cur, last_ok)  # checkpoint: a later run picks up from here

    save(path, hunt, raw, cur, last_ok)
    print("wrote", path, "seasons:", sorted(raw))


if __name__ == "__main__":
    main()
