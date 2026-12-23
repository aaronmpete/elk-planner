"""Write site/data/finder.json: every general-season hunt an ordinary hunter can actually go on, rated 1-10.

The home page's Hunt Finder, the "Top picks" on each planner and "The short version" on each unit page all
read this one file, so a unit's rating is the same everywhere.

What gets in: units with a general season for that weapon (a tag you buy, or a nonresident general draw).
What stays out, on purpose:
  * units whose only season for the weapon is inside a small special area (Washington elk areas);
  * Montana districts where FWP issues bull or buck permits, because the general license is limited there;
  * units averaging under MIN_HUNTERS hunters a year, where a few lucky hunters can fake a great number.

How it's rated: rates come from the last 5 seasons and are pulled toward the state average when few hunters
reported (PRIOR). Each figure becomes a percentile against every general hunt for that species and weapon in
the five states, then GOALS weights them. Units under PRIVATE public land can't rate above 5: a do-it-yourself
hunter would need a landowner's permission. Montana and Wyoming don't split harvest by weapon, so their
all-weapon figures are rated in the rifle pool and marked "x".

Kept free of the heavy pipeline imports so it can be run on its own:  python pipeline/finder.py
"""
import bisect
import json
import math
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "site", "data")
STATES = ["id", "mt", "or", "wa", "wy"]
WEAPON = {"modern": "r", "rifle": "r", "archery": "a", "muzzleloader": "m", "all": "x"}
MIN_HUNTERS = 50
PRIOR = 100          # hunters' worth of state average mixed into every rate
PRIVATE = 0.15
# s success, t trophy animals per hunter, q few hunters per square mile of public land, p public land share
GOALS = {"meat": dict(s=.7, q=.15, p=.15), "big": dict(t=.7, s=.1, q=.1, p=.1),
         "quiet": dict(q=.6, p=.25, s=.15), "all": dict(s=.35, t=.25, q=.2, p=.2)}
GOAL_ORDER = ["all", "meat", "big", "quiet"]


def load(name):
    p = os.path.join(DATA, name)
    if not os.path.exists(p):
        return None
    with open(p) as f:
        return json.load(f)


def rings(g):
    if not g:
        return []
    return [g["coordinates"][0]] if g["type"] == "Polygon" else [p[0] for p in g["coordinates"]]


def centroid(geoms):
    """Area-weighted centre of a unit's outline, as (lat, lon)."""
    A = X = Y = 0.0
    for g in geoms:
        for r in rings(g):
            a = x = y = 0.0
            for (x0, y0), (x1, y1) in zip(r, r[1:] + r[:1]):
                c = x0 * y1 - x1 * y0
                a += c; x += (x0 + x1) * c; y += (y0 + y1) * c
            if a:
                w = abs(a)
                A += w; X += w * x / (3 * a); Y += w * y / (3 * a)
    return (round(Y / A, 3), round(X / A, 3)) if A else None


def open_to_all(g):
    return not g.get("who") or re.search(r"open to all", g["who"], re.I)


def build_species(sp):
    hunts = []
    WILD = load("wilderness.json") or {}
    for st in STATES:
        S, R = load(f"{st}-{sp}.json"), load(f"{st}-{sp}-regs.json")
        if not S or not R:
            continue
        C = S["config"]
        land = load(f"land-{st}-{sp}.json") or load(f"land-{st}.json") or {}
        land = land.get("units", {})
        zone_of = {u: z for z in S["zones"] for u in z["units"]}
        geo = {}
        for f in S["geo"]["features"]:
            geo.setdefault(f["properties"]["unit"], []).append(f["geometry"])
        cols = {c: i for i, c in enumerate(S["harvest"]["cols"])}
        years = range(C["lastYear"] - 4, C["lastYear"] + 1)
        rows = {}
        for r in S["harvest"]["rows"]:
            if r[cols["year"]] in years and r[cols["hunters"]]:
                rows.setdefault((r[cols["method"]], r[cols["unit"]]), []).append(r)
        permit = {u for h in R["hunts"].values() if re.search(r"\bpermit\b", h.get("name") or "", re.I) for u in h["units"]} if st == "mt" else set()
        for w in C["weapons"]:
            W = WEAPON.get(w["key"])
            if not W:
                continue          # residents / nonresidents repeat the "all" rows
            got = []
            for info in S["units"]:
                u = info["unit"]
                reg = R["units"].get(u, {"general": []})
                seasons = [g for g in reg["general"] if g["w"] in ("", w["key"]) and open_to_all(g)]
                if st == "wa":
                    seasons = [g for g in seasons if not g.get("where")]
                if R.get("noGeneral"):
                    if u in permit:
                        continue
                elif w["key"] != "all" and not seasons or w["key"] == "all" and not reg["general"]:
                    continue
                rr = rows.get((w["key"], u))
                if not rr:
                    continue
                g = lambda r, c: r[cols[c]]
                N = sum(g(r, "hunters") for r in rr)
                H = sum(g(r, "harvest") or 0 for r in rr)
                if N / len(rr) < MIN_HUNTERS:
                    continue
                tr = [r for r in rr if g(r, "sixPct") is not None or g(r, "antlered") == 0]
                TN = sum(g(r, "hunters") for r in tr)
                T = sum((g(r, "antlered") or 0) * (g(r, "sixPct") or 0) / 100 for r in tr)
                has6 = any(g(r, "sixPct") is not None for r in rr)
                l = land.get(u, {})
                pub = l.get("all") if l.get("all") is not None else info.get("publicShare")
                sqmi = (info.get("areaKm2") or 0) * 0.386102
                z = zone_of.get(u, {})
                # which tag covers the weapon (Idaho elk A or B tags), and nonresident general-draw odds
                tags = sorted({m.group(1) for s in seasons for m in [re.match(r"Elk ([AB]) Tag", s.get("tag") or "")] if m})
                odds = None
                if z.get("draw"):
                    o = [(z["draw"][t], t) for t in tags if z["draw"].get(t) is not None]
                    odds = max(o)[0] if o else None
                elif info.get("nrDraw"):
                    o = [x["odds"] for x in info["nrDraw"].values() if x and x.get("odds") is not None]
                    odds = max(o) if o else None
                when = []
                for s in sorted(seasons, key=lambda s: s.get("open") or ""):
                    if s.get("open") and [s["open"], s["close"]] not in when:
                        when.append([s["open"], s["close"]])
                c = centroid(geo.get(u, []))
                if not c:
                    continue
                got.append({"st": st, "u": u, "n": info.get("name") or "", "w": W, "ll": c, "pub": round(pub, 3) if pub is not None else None,
                            "sq": round(sqmi), "hy": round(N / len(rr)), "N": N, "H": H, "TN": TN, "T": T, "six": has6,
                            "den": N / len(rr) / (sqmi * pub) if sqmi and pub and pub >= 0.01 else None,
                            "z": (z.get("zone") if st == "id" else info.get("area")) or "", "tg": "".join(tags), "od": odds,
                            "cap": 1 if z.get("capped") == "Yes" or (z.get("capped") == "B tag only" and tags == ["B"]) else 0,
                            "d": when[:5], "wild": WILD.get(f"{st}-{sp}", {}).get(u, 0)})
            # pull small samples toward the state's own average
            sN, sH = sum(x["N"] for x in got), sum(x["H"] for x in got)
            tN, tT = sum(x["TN"] for x in got), sum(x["T"] for x in got)
            for x in got:
                x["raw"] = x["H"] / x["N"]
                x["s"] = (x["H"] + PRIOR * sH / sN) / (x["N"] + PRIOR)
                x["t"] = (x["T"] + PRIOR * tT / tN) / (x["TN"] + PRIOR) if x["six"] and tN and tT else None
                x["q"] = -x["den"] if x["den"] is not None else None
                x["p"] = x["pub"]
            hunts += got
    # rate against the pool: same species, same weapon, all five states
    for W, members in (("r", ("r", "x")), ("a", ("a",)), ("m", ("m",))):
        pool = [x for x in hunts if x["w"] in members]
        vals = {k: sorted(x[k] for x in pool if x[k] is not None) for k in "stqp"}

        def pc(k, v):
            s = vals[k]
            return (bisect.bisect_left(s, v) + bisect.bisect_right(s, v)) / 2 / len(s)
        for goal, wt in GOALS.items():
            for x in pool:
                have = {k: w for k, w in wt.items() if x[k] is not None}
                if goal == "big" and x["t"] is None:        # Wyoming counts no antler points: can't be judged on big bulls
                    x.setdefault("raw_", {})[goal] = None
                else:
                    x.setdefault("raw_", {})[goal] = sum(w * pc(k, x[k]) for k, w in have.items()) / sum(have.values())
            s = sorted(x["raw_"][goal] for x in pool if x["raw_"][goal] is not None)
            for x in pool:
                v = x["raw_"][goal]
                if v is None:
                    r = None
                else:
                    r = 100 * (bisect.bisect_left(s, v) + bisect.bisect_right(s, v)) / 2 / len(s)
                    if x["pub"] is not None and x["pub"] < PRIVATE:
                        r = min(r, 50 * r / 100)
                x.setdefault("score", {})[goal] = r
    out = []
    for x in hunts:
        out.append([x["st"], x["u"], x["n"], x["w"], x["ll"][0], x["ll"][1], x["sq"], x["pub"], round(x["raw"], 4),
                    round(x["t"], 4) if x["t"] is not None else None, x["hy"], round(x["den"], 2) if x["den"] is not None else None,
                    [round(x["score"][g], 1) if x["score"][g] is not None else None for g in GOAL_ORDER],
                    x["z"], x["tg"], x["od"], x["cap"], x["d"], round(x["wild"], 2)])
    return out


COLS = ["st", "u", "n", "w", "lat", "lon", "sq", "pub", "succ", "big", "hy", "den", "sc", "z", "tg", "od", "cap", "d", "wild"]


def build():
    out = {"cols": COLS, "goals": GOAL_ORDER, "species": {}, "states": {}, "units": {}}
    for sp in ("elk", "deer"):
        out["species"][sp] = build_species(sp)
        for st in STATES:
            S = load(f"{st}-{sp}.json")
            if not S:
                continue
            C = S["config"]
            s = out["states"].setdefault(st, {"name": C["name"], "slug": C["state"], "unit": C["unitWord"], "years": {}})
            s["years"][sp] = f'{C["lastYear"] - 4}–{C["lastYear"]}'
            # every unit, for "go straight to a unit"
            out["units"][f"{st}-{sp}"] = [[u["unit"], u.get("name") or ""] for u in S["units"]]
    with open(os.path.join(DATA, "finder.json"), "w") as f:
        json.dump(out, f, separators=(",", ":"), ensure_ascii=False)
    print("  finder:", {k: len(v) for k, v in out["species"].items()}, os.path.getsize(os.path.join(DATA, "finder.json")) // 1024, "KB")


if __name__ == "__main__":
    build()
