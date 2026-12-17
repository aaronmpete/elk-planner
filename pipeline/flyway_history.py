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
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import ROOT, SITE_DATA, get_json  # noqa: E402

ARCHIVE = "https://archive-api.open-meteo.com/v1/archive"
FIRST = date(2013, 9, 1)
THR = 8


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


def pull(batch, end):
    p = {"latitude": ",".join(str(a["lat"]) for a in batch), "longitude": ",".join(str(a["lon"]) for a in batch),
         "start_date": FIRST.isoformat(), "end_date": end.isoformat(),
         "daily": "temperature_2m_mean,temperature_2m_min,snowfall_sum,wind_direction_10m_dominant,wind_speed_10m_max",
         "temperature_unit": "fahrenheit", "wind_speed_unit": "mph", "precipitation_unit": "inch", "timezone": "America/Los_Angeles"}
    r = get_json(ARCHIVE, p)
    return r if isinstance(r, list) else [r]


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
    tw, h, H = 5.0, 0.0, []
    for i, tf in enumerate(s["t"]):
        ta = (tf - 32) * 5 / 9
        hc = 15 + 1.2 * s["ws"][i]
        tau = 0.5 * 4.18e6 / hc / 86400
        a2 = (1.4 if s["sn"][i] > 2 else 2.2) ** 2
        if s["days"][i][5:] == "09-01":
            tw, h = 15.0, 0.0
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


def main():
    A = areas()
    end = date.today() - timedelta(days=6)  # the archive lags by about 5 days
    S = {}
    for i in range(0, len(A), 8):
        batch = A[i:i + 8]
        for a, r in zip(batch, pull(batch, end)):
            S[a["id"]] = series(r["daily"])
        print("pulled", [a["id"] for a in batch])
    days = S[A[0]["id"]]["days"]
    W = {k: wsi(v) for k, v in S.items()}
    out = {"source": "Open-Meteo historical weather (ERA5)", "through": end.isoformat(), "threshold": THR, "areas": {}}
    hunt = [a for a in A if not a["up"]]
    for t in hunt:
        ups = [(u, math.exp(-km(t, u) / 500)) for u in A if u["lat"] > t["lat"] + 0.8 and abs(u["lon"] - t["lon"]) < 8.5 and side(u) == side(t)]
        ice = marsh_ice(S[t["id"]])
        s = S[t["id"]]
        prev = {u["id"]: 0 for u, _ in ups}
        seasons = {}
        for i, d in enumerate(days):
            se = season_of(d)
            if d[5:] == "09-01":
                prev = {k: 0 for k in prev}
            if se is None:
                continue
            sw = sum(w for _, w in ups)
            push = 0.0
            for u, w in ups:
                v = W[u["id"]][i]
                left = math.exp(-prev[u["id"]] / 5)
                push += w * min(max((v - THR) / 8, 0), 1.5) * left
                if v > THR:
                    prev[u["id"]] += 1
            push = push / sw if sw else 0
            nc = max(0.0, math.cos(math.radians(s["wd"][i]))) * min(1.0, s["ws"][i] / 15)
            still = 1.0 if ice[i] <= 0 else 0.6 if ice[i] < 2.5 else 0.0
            hold = 0.35 + 0.65 * still
            score = round(min(max(push * 1.6 * 0.85 + nc * 0.18 * min(1, push * 4), 0), 1) * hold * 100)
            z = seasons.setdefault(se, {"push": [], "wsi8": None, "marsh": None, "frozen": 0, "low": 99})
            if score >= 60:
                z["push"].append([d, score])
            if z["wsi8"] is None and W[t["id"]][i] >= THR and d[5:7] not in ("09",):
                z["wsi8"] = d
            if ice[i] >= 2.5:
                z["frozen"] += 1
                if z["marsh"] is None:
                    z["marsh"] = d
            z["low"] = min(z["low"], round(s["t"][i]))
        done = {str(k): v for k, v in seasons.items() if datetime.strptime(f"{k + 1}-02-28", "%Y-%m-%d").date() <= end}

        def doy(d):  # days since Sept 1, to take medians across seasons
            x = datetime.strptime(d, "%Y-%m-%d").date()
            return (x - date(season_of(d), 9, 1)).days

        def med(key):
            v = [doy(z[key]) for z in done.values() if z[key]]
            return round(statistics.median(v)) if v else None

        weeks = [0] * 26  # push days by week from Sept 1, across all finished seasons
        for z in done.values():
            for d, _ in z["push"]:
                weeks[min(25, doy(d) // 7)] += 1
        first_push = [doy(z["push"][0][0]) for z in done.values() if z["push"]]
        out["areas"][t["id"]] = {
            "seasons": {k: {"wsi8": z["wsi8"], "marsh": z["marsh"], "frozen": z["frozen"], "low": z["low"],
                            "pushes": len(z["push"]), "top": sorted(z["push"], key=lambda x: -x[1])[:5]}
                        for k, z in seasons.items()},
            "median": {"wsi8": med("wsi8"), "marsh": med("marsh"),
                       "first_push": round(statistics.median(first_push)) if first_push else None,
                       "frozen": round(statistics.median([z["frozen"] for z in done.values()])) if done else None},
            "push_weeks": weeks, "n_seasons": len(done),
        }
        print(t["id"], out["areas"][t["id"]]["median"])
    path = os.path.join(SITE_DATA, "flyway-history.json")
    with open(path, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print("wrote", path)


if __name__ == "__main__":
    main()
