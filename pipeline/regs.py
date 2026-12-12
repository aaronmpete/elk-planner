"""Seasons and rules for each planner's units: every general season (dates, legal animal, who may
hunt, notes), the special-permit (Washington) or controlled (Idaho) draw hunts that cover the unit
with last year's draw and harvest results, and links to the agency's own pages.

Writes site/data/<st>-<species>-regs.json:

  year      regulation year shown
  links     [{t, url}] agency pages for the whole state
  units     {unit: {general: [season], hunts: [hunt key], notes: [text], url}}
  hunts     {key: hunt}, so a hunt covering many units is stored once

  season    {w: weapon key or "", method, open, close ("YYYY-MM-DD"), legal, who, notes, where, tag}
  hunt      {num, name, w, method, dates: [[open, close]], legal, who, permits, units, where, notes,
             url, draw: {year, apps, drew, odds, resApps, resDrew, nrApps, nrDrew},
             last: {year, hunters, harvest, success, apps, permits}}

Washington comes from WDFW's Hunt Planner GIS service (the same one wa.py uses), Idaho from IDFG's
Hunt Planner (its hunt list API and one page per hunt). Downloads are cached in pipeline/.cache.
"""
import collections
import concurrent.futures
import datetime
import html as _html
import json
import os
import re
from zoneinfo import ZoneInfo

import pyproj
from shapely import make_valid
from shapely.geometry import shape
from shapely.ops import transform  # noqa: shapely 2 still ships it

from common import CACHE, ROOT, SITE_DATA, arcgis_query, cached, get_json, get_text, planner_files

WA_YEAR = 2026            # Washington regulation year (bump with REG_YEAR in wa.py)
ID_YEAR = 2026            # Idaho regulation year: seasons run Jul 1 of this year to Jun 30 the next
PACIFIC = ZoneInfo("America/Los_Angeles")

GIS = "https://geodataservices.wdfw.wa.gov/arcgis/rest/services/WP_HuntPlanner"
WA_REGS = GIS + "/Regulation/MapServer/1/query"
WA_AREAS = GIS + "/Regulation/MapServer/0/query"
WA_HARVEST = GIS + "/Harvest/MapServer/1/query"
WA_LINKS = [
    {"t": "WDFW big game hunting regulations", "url": "https://wdfw.wa.gov/hunting/regulations/big-game"},
    {"t": "WDFW special hunts and permit applications", "url": "https://wdfw.wa.gov/hunting/special-hunts"},
    {"t": "WDFW Hunt Planner map", "url": "https://geodataservices.wdfw.wa.gov/hp/"},
]
IDFG = "https://idfg.idaho.gov/ifwis/huntplanner"
ID_LINKS = [
    {"t": "IDFG Big Game Seasons and Rules, " + str(ID_YEAR), "url": f"https://idfg.idaho.gov/sites/default/files/seasons-rules-big-game-{ID_YEAR}.pdf"},
    {"t": "IDFG Hunt Planner", "url": IDFG + "/"},
    {"t": "IDFG controlled hunt draw odds", "url": IDFG + "/odds/"},
]


def weapon(method):
    m = (method or "").lower()
    if "archery or muzzle" in m:
        return ""
    if "archery" in m:
        return "archery"
    if "muzzle" in m:
        return "muzzleloader"
    if "firearm" in m:
        return "modern"
    if "any weapon" in m:
        return "rifle"
    return ""


def wa_day(ms):
    """WDFW dates are midnight Pacific stored as UTC epoch milliseconds."""
    if ms is None:
        return None
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).astimezone(PACIFIC).date().isoformat()


def clean(s):
    s = re.sub(r"\s+", " ", (s or "").strip())
    return s or None


# ---------------------------------------------------------------- Washington

def wa_area_gmus(unit_ids, gmu_geo):
    """Which GMUs each Elk/Deer Area overlaps (at least 1% of the area or 1 km²)."""
    if not unit_ids:
        return {}
    ids = sorted(unit_ids)
    feats = cached("wa_reg_areas_" + str(abs(hash(tuple(ids))) % 10**8), lambda: [
        f for i in range(0, len(ids), 200) for f in arcgis_query(
            WA_AREAS, where="UnitID IN (%s)" % ",".join(map(str, ids[i:i + 200])), out_fields="UnitID",
            f="geojson", outSR=4326, maxAllowableOffset=0.0005)])
    to_m = pyproj.Transformer.from_crs(4326, 5070, always_xy=True).transform
    gmus = [(f["properties"]["unit"], make_valid(transform(to_m, shape(f["geometry"]))).buffer(0)) for f in gmu_geo["features"]]
    out = collections.defaultdict(list)
    for f in feats:
        if not f.get("geometry"):
            continue
        g = make_valid(transform(to_m, shape(f["geometry"]))).buffer(0)
        if g.is_empty:
            continue
        for u, ug in gmus:
            if g.intersects(ug):
                a = g.intersection(ug).area
                if a >= 1e6 or a >= 0.01 * g.area:
                    out[f["properties"]["UnitID"]].append(u)
    return out


def points(x):
    """Bucks taken by point class, as in WDFW's deer harvest reports: classes 1, 2, 3, 4 and 5+ points.
    4+ is the 4 and 5+ classes together."""
    b = x.get("HarvestAntlered") or 0
    p4, p5 = (x.get("HarvestPoint4") or 0) + (x.get("HarvestPoint5") or 0), x.get("HarvestPoint5") or 0
    return {"bucks": b, "p4n": p4, "p5n": p5, "p4": round(p4 / b, 4) if b else None, "p5": round(p5 / b, 4) if b else None}


def wa_build(path, d):
    C = d["config"]
    sp = C["species"]["key"]
    cat = "Elk" if sp == "elk" else "Deer"
    harvest_animal = "Elk" if sp == "elk" else "Deer (All Species)"
    regs = cached(f"wa_regs_all_{cat}_{WA_YEAR}", lambda: arcgis_query(
        WA_REGS, where=f"AnimalCategory='{cat}' AND LicenseYear={WA_YEAR}", order_by="RegulationUnitID", page=1000))
    last = cached(f"wa_permit_harvest_{cat}_{WA_YEAR - 1}", lambda: arcgis_query(
        WA_HARVEST, where=f"Animal='{harvest_animal}' AND Opportunity='Special Permit' AND UnitType='Hunt Number' AND LicenseYear={WA_YEAR - 1}",
        order_by="ID"))
    last = {(int(x["UnitNumber"]), (x["UnitName"] or "").strip().lower()): x for x in last}
    gmus = {u["unit"] for u in d["units"]}
    area_ids = {x["UnitID"] for x in regs if x["UnitType"] not in ("GMU",) and x["UnitID"]}
    area_gmus = wa_area_gmus(area_ids, d["geo"])

    def units_of(x):
        if x["UnitType"] == "GMU":
            return [str(x["Unit"])] if str(x["Unit"]) in gmus else []
        return [u for u in area_gmus.get(x["UnitID"], []) if u in gmus]

    def where_of(x):
        if x["UnitType"] == "GMU":
            return None
        return clean(x.get("UnitNumberTypeText")) or (x["UnitType"] + " " + str(x["Unit"] or ""))

    def notes_of(x):
        n = [clean(x.get("NoteDescriptions"))] + [clean(t) for t in (x.get("Remarks") or "").split("|")]
        if x.get("ExceptionUnit"):
            n.append("Except %s %s." % (x.get("ExceptionUnitType") or "", x["ExceptionUnit"]))
        out = []
        for t in n:
            if t and t not in out and t != clean(x.get("HunterRestriction")):
                out.append(t)
        return out

    units = {u: {"general": [], "hunts": [], "notes": []} for u in sorted(gmus, key=lambda s: int(s))}
    hunts = {}
    for x in regs:
        us = units_of(x)
        if not us:
            continue
        if x["Opportunity"] == "General Season":
            s = {"w": weapon(x["Method"]), "method": x["Method"], "open": wa_day(x["StartDate"]), "close": wa_day(x["EndDate"]),
                 "legal": clean(x["LegalHarvest"]), "who": clean(x["HunterRestriction"]), "notes": notes_of(x), "where": where_of(x)}
            if sp == "deer" and x.get("Animal"):
                s["legal"] = {"Mule Deer": "Mule deer", "White-tailed Deer": "Whitetail", "Black-tailed Deer": "Blacktail"}.get(x["Animal"], x["Animal"]) + ": " + (s["legal"] or "")
            for u in us:
                if s not in units[u]["general"]:
                    units[u]["general"].append(s)
        elif x["Opportunity"] == "Special Permit" and x.get("PermitHuntNumber"):
            k = str(x["PermitHuntNumber"])
            h = hunts.get(k)
            if not h:
                name = clean(x.get("PermitHuntName")) or ""
                prev = last.get((int(x["PermitHuntNumber"]), name.lower()))
                h = hunts[k] = {
                    "num": k, "name": name, "w": weapon(x["Method"]), "method": x["Method"], "dates": [],
                    "legal": clean(x["LegalHarvest"]), "who": clean(x["HunterRestriction"]), "category": clean(x.get("HuntCategory")),
                    "permits": x.get("PermitTotalIssued"), "units": [], "areas": [], "notes": notes_of(x),
                    "last": None if not prev else {
                        "year": WA_YEAR - 1, "apps": prev.get("Applications"), "permits": prev.get("PermitsIssued"),
                        "hunters": prev.get("Hunters"), "harvest": prev.get("HarvestTotal"),
                        "success": None if prev.get("SuccessRate") is None else prev["SuccessRate"] / 100,
                        "odds": round(prev["PermitsIssued"] / prev["Applications"], 4) if prev.get("Applications") and prev.get("PermitsIssued") is not None else None,
                        **(points(prev) if sp == "deer" else {})}}
            dr = [wa_day(x["StartDate"]), wa_day(x["EndDate"])]
            if dr not in h["dates"]:
                h["dates"].append(dr)
            w = where_of(x)
            if w and w not in h["areas"]:
                h["areas"].append(w)
            for u in us:
                if u not in h["units"]:
                    h["units"].append(u)
                if k not in units[u]["hunts"]:
                    units[u]["hunts"].append(k)
    for h in hunts.values():
        h["dates"].sort()
        h["units"].sort(key=int)
        h["where"] = ", ".join(h.pop("areas")) or None
    for u, x in units.items():
        x["general"].sort(key=lambda s: (["archery", "muzzleloader", "modern", "rifle", ""].index(s["w"]), s["open"] or "", s["where"] or ""))
        x["hunts"].sort(key=lambda k: (["archery", "muzzleloader", "modern", "rifle", ""].index(hunts[k]["w"]), (hunts[k]["dates"] or [[""]])[0][0]))
    return {"year": WA_YEAR, "agency": "WDFW", "drawWord": "Special permit", "links": WA_LINKS, "units": units, "hunts": hunts}


# ---------------------------------------------------------------- Idaho

def id_unit_ids():
    """IDFG's internal unit IDs (unit.aspx?ID=n) mapped to unit names such as '4A'."""
    def fetch():
        out = {}
        misses = 0
        for i in range(1, 400):
            try:
                t = get_text(f"{IDFG}/unit.aspx?ID={i}", tries=2)
            except Exception:
                t = ""
            m = re.search(r'<h1 id="Title">\s*Unit\s+([0-9]+[A-Z]?)\s*<', t)
            if m:
                out[m.group(1)] = i
                misses = 0
            else:
                misses += 1
                if misses > 40 and len(out) > 90:
                    break
        return out
    return cached("id_unit_ids", fetch)


def id_hunt_page(hid):
    t = get_text(f"{IDFG}/hunt/{hid}")
    cl = lambda c: clean(_html.unescape(re.sub(r"<[^>]+>", " ", c)))
    page = {}
    m = re.search(r"<dt>Restrictions</dt>(.*?)</dl>", t, re.S)
    page["restrictions"] = [cl(x) for x in re.findall(r"<li>(.*?)</li>", m.group(1), re.S)] if m else []
    m = re.search(r'<p id="Notes">(.*?)</p>', t, re.S)
    page["notes"] = cl(m.group(1)) if m else None
    m = re.search(r'<div id="Details">(.*?)</div>', t, re.S)
    page["details"] = [cl(x) for x in re.findall(r"<dd>(.*?)</dd>", m.group(1), re.S)] if m else []
    m = re.search(r'<div id="AreaNote"><dl><dt>(.*?)</dt><dd>(.*?)</dd>', t, re.S)
    page["areaNote"] = re.sub(r"\.?\s*Area Size:", ". Area size:", cl(m.group(2))) if m else None
    page["unitLinks"] = re.findall(r'unit\.aspx\?ID=\d+" title="More information about this unit\.">([^<]+)<', t)
    tables = []
    for tb in re.findall(r"<table.*?</table>", t, re.S):
        rows = [[cl(c) or "" for c in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", r, re.S)] for r in re.findall(r"<tr[^>]*>(.*?)</tr>", tb, re.S)]
        tables.append(rows)
    num = lambda v: float(v.replace(",", "")) if v and re.fullmatch(r"[\d,.]+", v) else None
    for rows in tables:
        if len(rows) < 3:
            continue
        head = rows[0] + rows[1]
        if rows[0] and rows[0][0] == "Year" and "Success%" in rows[0] and "Hunters" in rows[0]:
            r = dict(zip(rows[0], rows[1]))
            page["last"] = {"year": int(r["Year"]), "hunters": num(r["Hunters"]), "harvest": num(r["Harvest"]),
                            "success": None if num(r["Success%"]) is None else num(r["Success%"]) / 100}
        elif "1st Choice" in head and "2nd Choice" in head and len(rows) > 2:
            r = rows[2]
            if len(r) >= 12 and r[0].isdigit():
                page.setdefault("draw", {}).update({"year": int(r[0]), "apps": num(r[4]), "drew": num(r[5]),
                                                    "apps2": num(r[7]), "drew2": num(r[8]), "permits": num(r[11])})
        elif "Resident" in head and "NonResident" in head and len(rows) > 2:
            r = rows[2]
            if len(r) >= 12 and r[0].isdigit():
                page.setdefault("draw", {}).update({"year": int(r[0]), "resApps": num(r[4]), "resDrew": num(r[5]),
                                                    "nrApps": num(r[7]), "nrDrew": num(r[8])})
    return page


def id_build_all(datas):
    """Idaho elk and deer regs at once (they share the unit list and the hunt pages)."""
    ids = id_unit_ids()
    games = {"elk": 2, "deer": 1}
    rows = {}
    for sp, g in games.items():
        for u, uid in ids.items():
            r = cached(f"id_hunts_{ID_YEAR}_{sp}_{u}", lambda g=g, uid=uid: get_json(
                IDFG + "/api/1.1/list/", {"game": g, "unit": uid, "start": f"{ID_YEAR}-7-1", "end": f"{ID_YEAR + 1}-6-30",
                                          "limit": 2000, "offset": 0}).get("rows", []))
            rows[(sp, u)] = r
    hids = sorted({x["id"] for r in rows.values() for x in r})
    pages = {}
    def one(h):
        return h, cached(f"id_hunt_{ID_YEAR}_{h}", lambda: id_hunt_page(h))
    with concurrent.futures.ThreadPoolExecutor(6) as ex:
        for h, p in ex.map(one, hids):
            pages[h] = p
    out = {}
    for sp in games:
        if sp not in datas:
            continue
        units_known = {u["unit"] for u in datas[sp]["units"]}
        units, hunts = {}, {}
        for u, uid in ids.items():
            if u not in units_known:
                continue
            x = units[u] = {"general": [], "hunts": [], "notes": [], "url": f"{IDFG}/unit.aspx?ID={uid}"}
            for r in rows[(sp, u)]:
                p = pages.get(r["id"], {})
                open_ = datetime.datetime.strptime(r["open"], "%m/%d/%y").date().isoformat() if r.get("open") else None
                close = datetime.datetime.strptime(r["close"], "%m/%d/%y").date().isoformat() if r.get("close") else None
                game = r.get("game") or ""
                legal = (r.get("ornament") or "")
                if sp == "deer" and game and game != "Mule and White-tailed Deer":
                    legal = game.replace("White-tailed Deer", "Whitetail") + ": " + legal.lower()
                notes = [t for t in (p.get("restrictions") or []) + ([p["notes"]] if p.get("notes") else []) if t]
                url = f"{IDFG}/hunt/{r['id']}"
                if r["season"].startswith("General"):
                    area = clean(r.get("area"))
                    part = area if area and re.search(r"(?i)portion|private|within|except|part", area) else None
                    x["general"].append({"w": weapon(r["method"]), "method": r["method"], "open": open_, "close": close,
                                         "legal": legal, "who": "Youth only" if "Youth" in r["season"] else None,
                                         "notes": notes, "where": part, "tag": clean(r.get("tag")), "url": url})
                else:
                    k = str(r.get("number") or r["id"])
                    h = hunts.get(k)
                    if not h:
                        d = p.get("draw") or {}
                        perm = r.get("permits") if r.get("permits") not in (None, 99999, 999999) else None
                        draw = None
                        if d.get("apps"):
                            draw = {"year": d["year"], "apps": d.get("apps"), "drew": d.get("drew"),
                                    "odds": round(min(1, (d.get("drew") or 0) / d["apps"]), 4),
                                    "resApps": d.get("resApps"), "resDrew": d.get("resDrew"),
                                    "nrApps": d.get("nrApps"), "nrDrew": d.get("nrDrew")}
                        h = hunts[k] = {"num": k, "name": "Hunt area " + (r.get("area") or ""), "w": weapon(r["method"]),
                                        "method": r["method"], "dates": [], "legal": legal,
                                        "who": "Youth only" if "Youth" in r["season"] else "Outfitter allocated" if "Outfitter" in r["season"] else None,
                                        "category": r["season"].replace("Controlled Hunt ", "") or None, "permits": perm,
                                        "units": [], "where": re.sub(r"\.+\s*Area [Ss]ize:", ". Area size:", p.get("areaNote") or "") or None, "notes": notes, "url": url, "draw": draw,
                                        "last": p.get("last")}
                    if [open_, close] not in h["dates"]:
                        h["dates"].append([open_, close])
                    if u not in h["units"]:
                        h["units"].append(u)
                    if k not in x["hunts"]:
                        x["hunts"].append(k)
            order = ["archery", "muzzleloader", "rifle", "modern", ""]
            x["general"].sort(key=lambda s: (order.index(s["w"]), s["open"] or "", s["where"] or ""))
            x["hunts"].sort(key=lambda k: (order.index(hunts[k]["w"]), (hunts[k]["dates"] or [[""]])[0][0] or ""))
        for h in hunts.values():
            h["dates"].sort()
            h["units"].sort(key=lambda s: (int(re.sub(r"\D", "", s) or 0), s))
        out[sp] = {"year": ID_YEAR, "agency": "IDFG", "drawWord": "Controlled hunt", "links": ID_LINKS, "units": units, "hunts": hunts}
    return out


# ---------------------------------------------------------------- flags

FLAG_PATTERNS = [
    ("cwd", "Chronic wasting disease rules", r"chronic wasting|\bCWD\b"),
    ("closed", "Closed areas", r"\bclosed\b"),
    ("vehicle", "Motor vehicle restrictions", r"motori[sz]ed|motor vehicle|vehicle restrict"),
]
# Washington's CWD rules aren't in its season table. WDFW (2025 rules): harvested deer, elk and moose must be
# tested in any WDFW region where CWD has been found (Region 1 so far: the 100-series GMUs), carcasses may
# not leave Region 1 whole, and baiting is banned in GMUs 124, 127 and 130.
WA_CWD_URL = "https://wdfw.wa.gov/species-habitats/diseases/chronic-wasting/info-for-hunters"


def add_flags(st, units, hunts):
    """Per unit: [{k, t, notes: [the agency's own wording]}] for CWD rules, closed areas and vehicle rules."""
    for u, x in units.items():
        texts = [n for s in x["general"] for n in (s.get("notes") or [])] + [s["where"] for s in x["general"] if s.get("where")]
        texts += [n for k in x["hunts"] for n in (hunts[k].get("notes") or [])]
        flags = []
        for k, t, pat in FLAG_PATTERNS:
            hits = []
            for n in texts:
                if re.search(pat, n, re.I) and n not in hits:
                    hits.append(n)
            if hits:
                flags.append({"k": k, "t": t, "notes": hits[:3]})
        if st == "wa" and re.fullmatch(r"1\d\d", u) and not any(f["k"] == "cwd" for f in flags):
            flags.insert(0, {"k": "cwd", "t": "Chronic wasting disease rules", "url": WA_CWD_URL, "notes": [
                "CWD has been found in WDFW Region 1. Deer, elk and moose taken here must be tested, and whole carcasses may not leave Region 1."
                + (" Baiting is banned in this GMU." if u in ("124", "127", "130") else "")]})
        x["flags"] = flags


# ---------------------------------------------------------------- build

def write(name, data):
    add_flags(name[:2], data["units"], data["hunts"])
    data = {"built": datetime.date.today().isoformat(), **data}
    path = os.path.join(SITE_DATA, name + ".json")
    with open(path, "w") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    n = sum(len(u["general"]) for u in data["units"].values())
    print(f"  wrote {os.path.relpath(path, ROOT)}: {n} unit seasons, {len(data['hunts'])} draw hunts, {os.path.getsize(path) // 1024} KB")


def build(codes=None):
    print("Seasons and rules")
    paths = [p for p in planner_files() if not codes or os.path.basename(p)[:2] in codes]
    by_state = collections.defaultdict(dict)
    for p in paths:
        with open(p) as f:
            d = json.load(f)
        by_state[os.path.basename(p)[:2]][d["config"]["species"]["key"]] = d
    for st, datas in by_state.items():
        try:
            if st == "wa":
                for sp, d in datas.items():
                    write(f"wa-{sp}-regs", wa_build(None, d))
            elif st == "id":
                for sp, r in id_build_all(datas).items():
                    write(f"id-{sp}-regs", r)
        except Exception as e:  # agency site down: keep the last files
            print(f"  WARNING: {st} seasons and rules not rebuilt, keeping the existing files:", e)


if __name__ == "__main__":
    import sys
    build(sys.argv[1:] or None)
