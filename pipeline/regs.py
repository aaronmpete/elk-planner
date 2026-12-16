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


# WDFW's 2026 pamphlet corrections (April 16 and 22, 2026) that its Hunt Planner data doesn't carry yet.
# Checked by hand; add more as they're confirmed. {(species, hunt number): fields to set}
WA_FIXES = {
    ("elk", "2085"): {"dates": [["2026-09-30", "2026-10-06"]]},   # Bethel (quality, muzzleloader)
    ("elk", "2086"): {"dates": [["2026-09-30", "2026-10-06"]]},   # Rimrock
    ("elk", "2087"): {"dates": [["2026-09-30", "2026-10-06"]]},   # Cowiche
    ("elk", "2238"): {"permits": 20},                             # Mallis: 20 permits, not 10
}


def wa_fix(sp, hunts):
    for (s, num), fix in WA_FIXES.items():
        if s == sp and num in hunts:
            hunts[num].update(fix)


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
    older = cached(f"wa_permit_harvest_hist_{cat}_{WA_YEAR - 1}", lambda: arcgis_query(
        WA_HARVEST, where=f"Animal='{harvest_animal}' AND Opportunity='Special Permit' AND UnitType='Hunt Number' AND LicenseYear>={WA_YEAR - 21}",
        order_by="ID"))
    hist_of = collections.defaultdict(dict)
    for x in older:
        e = {"a": x.get("Applications"), "d": x.get("PermitsIssued"), "h": x.get("Hunters"), "k": x.get("HarvestTotal")}
        if sp == "deer":
            pt = points(x)
            e.update({"m": pt["bucks"], "p4": pt["p4n"], "p5": pt["p5n"]})
        hist_of[(int(x["UnitNumber"]), (x["UnitName"] or "").strip().lower())][str(x["LicenseYear"])] = e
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
                        **(points(prev) if sp == "deer" else {})},
                    "hist": hist_of.get((int(x["PermitHuntNumber"]), name.lower())) or None}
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
    wa_fix(sp, hunts)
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
    hist = {}   # {hunt number: {year: {h, k, m, t, a, d, ra, rd, na, nd}}}: every season on the page
    for rows in tables:
        if len(rows) < 2:
            continue
        hd = rows[0] if rows[0] and rows[0][0] == "Year" else rows[1] if len(rows) > 1 and rows[1] and rows[1][0] == "Year" else None
        if not hd or "Hunt#" not in hd:
            continue
        ix = {c: i for i, c in enumerate(hd)}
        body = rows[1:] if hd is rows[0] else rows[2:]
        top = next((c for c in hd if re.fullmatch(r"%[456]\+Pts", c)), None)
        for r in body:
            if len(r) < len(hd) or not r[0].isdigit():
                continue
            y, hn = r[0], r[ix["Hunt#"]]
            e = hist.setdefault(hn, {}).setdefault(y, {})
            if "Hunters" in ix and "Harvest" in ix:
                e.update({"h": num(r[ix["Hunters"]]), "k": num(r[ix["Harvest"]])})
                m = num(r[ix["Antlered"]]) if "Antlered" in ix else None
                if m is not None:
                    e["m"] = m
                    if top and num(r[ix[top]]) is not None:
                        e["t"] = round(m * num(r[ix[top]]) / 100, 2)
            elif "Draw*" in ix and r[ix["Draw*"]] == "1":
                vals = [num(x) for x in r[ix["Draw*"] + 1:]]
                if "1st Choice Applicants" in hd:   # residency table: res apps, awarded, %, nr apps, awarded, %
                    e.update({"ra": vals[0], "rd": vals[1], "na": vals[3], "nd": vals[4]})
                else:                               # choice table: 1st apps, awarded, %, 2nd apps, awarded, %, total, quota
                    e.update({"a": vals[0], "d": vals[1]})
    page["histBy"] = hist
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
        return h, cached(f"id_hunt_v2_{ID_YEAR}_{h}", lambda: id_hunt_page(h))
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
                                        "last": p.get("last"), "hist": (p.get("histBy") or {}).get(k) or None}
                        hh = h["hist"] or {}
                        if hh:   # the page's newest season for this hunt number (the page can list sibling hunts first)
                            ly = max((y for y, e in hh.items() if e.get("h")), default=None)
                            if ly:
                                e = hh[ly]
                                h["last"] = {"year": int(ly), "hunters": e["h"], "harvest": e["k"],
                                             "success": round(e["k"] / e["h"], 3) if e.get("h") and e.get("k") is not None else None}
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


# ---------------------------------------------------------------- Montana

MT_YEAR = 2026            # Montana drawing year shown (FWP posts the year's drawing statistics in spring)
MYFWP = "https://myfwp.mt.gov"
MT_REPOS = {"elk": "28562", "deer": "28566"}     # FWP drawing-statistics repository folders
MT_ITEMS = {"elk": [("Elk Permit", "Elk permit"), ("Elk B", "Elk B license")],
            "deer": [("Deer Permit", "Deer permit"), ("Deer B", "Deer B license")]}
MT_LINKS = [
    {"t": "FWP drawing statistics", "url": MYFWP + "/fwpPub/drawingStatistics"},
    {"t": "FWP application and drawing dates", "url": "https://fwp.mt.gov/buyandapply/hunting-licenses/application-drawing-dates"},
    {"t": "FWP hunt planner", "url": MYFWP + "/fwpPub/planahunt"},
]


def mt_files(sp):
    """{report title: file url} from FWP's drawing-statistics list for one species folder."""
    import http.cookiejar
    import urllib.request
    jar = http.cookiejar.CookieJar()
    op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
    op.addheaders = [("User-Agent", "elk-planner data build"), ("X-Requested-With", "XMLHttpRequest")]
    op.open(MYFWP + "/fwpPub/drawingStatistics", timeout=120).read()
    page = op.open(MYFWP + "/fwpPub/repositoryList_input.action", data=("repositoryObjectId=" + MT_REPOS[sp]).encode(), timeout=120).read().decode("utf-8", "ignore")
    out = {}
    for href, text in re.findall(r'href="([^"]*getRepositoryFile[^"]*)"[^>]*>(.*?)</a>', page, re.S):
        t = clean(_html.unescape(re.sub(r"<[^>]+>", " ", text)))
        t = re.sub(r"\s+[\d.]+\s*[KM]B$", "", t or "")
        out[t] = href
    return out


def mt_pdf_lines(url):
    import io
    import urllib.request
    import pypdf
    req = urllib.request.Request(url, headers={"User-Agent": "elk-planner data build"})
    with urllib.request.urlopen(req, timeout=300) as r:
        pdf = pypdf.PdfReader(io.BytesIO(r.read()))
    return [l.strip() for pg in pdf.pages for l in pg.extract_text().splitlines()]


MT_RES = r"(NONRESIDENT LANDOWNER|RESIDENT LANDOWNER|NONRESIDENT|RESIDENT)"


def mt_parse(item, detail, summary):
    """Hunts from one item's detailed bonus-point report and summary report.
    {code: {desc, quota, total: [apps, succ], res: {'res'|'nr'|'resLO'|'nrLO': [[pts, apps, succ], ...]}}}"""
    up = item.upper()
    hunts = {}
    for l in detail:
        if not l.startswith(up):
            continue
        rest = l[len(up):].strip()
        rest = re.sub(r"^LICENSE\s+", "", rest)
        m = re.match(r"TOTAL\s+(\d{3}-\d{2})(.*?)\s+(\d+)\s+(\d+)\s+([\d.]+)$", rest)
        if m:
            h = hunts.setdefault(m.group(1), {"desc": clean(m.group(2)) or "", "res": {}})
            h["total"] = [int(m.group(3)), int(m.group(4))]
            continue
        m = re.match(r"(\d{3}-\d{2})(.*?)\s+" + MT_RES + r"\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)$", rest)
        if not m:
            continue
        code, desc, who, pts, apps, succ = m.group(1), clean(m.group(2)) or "", m.group(3), int(m.group(4)), int(m.group(5)), int(m.group(6))
        k = {"RESIDENT": "res", "NONRESIDENT": "nr", "RESIDENT LANDOWNER": "resLO", "NONRESIDENT LANDOWNER": "nrLO"}[who]
        h = hunts.setdefault(code, {"desc": desc, "res": {}})
        h["res"].setdefault(k, []).append([pts, apps, succ])
    for l in summary:
        m = re.match(r"(\d{3}-\d{2})(.*?)\s+(UNL|\d+)\s+(UNL|\d+)\s+\d+\s+\d+\s", l)
        if m and m.group(1) in hunts:
            hunts[m.group(1)]["quota"] = None if m.group(3) == "UNL" else int(m.group(3))
    for h in hunts.values():
        for v in h["res"].values():
            v.sort()
    return hunts


def mt_build_all(datas):
    out = {}
    for sp, d in datas.items():
        if sp not in MT_REPOS:
            continue
        units_known = [u["unit"] for u in d["units"]]
        region_of = {u["unit"]: u["unit"][0] for u in d["units"]}
        links = {u["unit"]: u.get("regsUrl") for u in d["units"]}
        files = cached(f"mt_drawfiles_{sp}_{MT_YEAR}", lambda sp=sp: mt_files(sp))
        units = {u: {"general": [], "hunts": [], "notes": [], "url": links.get(u)} for u in units_known}
        hunts = {}
        for item, label in MT_ITEMS[sp]:
            det = next((u for t, u in files.items() if t.startswith(f"{MT_YEAR} {item} Detailed Bonus Point")), None)
            summ = next((u for t, u in files.items() if t.startswith(f"{MT_YEAR} {item} Drawing Statistics")), None)
            if not det or not summ:
                print(f"  note: no {MT_YEAR} {item} drawing statistics on FWP's list")
                continue
            parsed = mt_parse(item, cached(f"mt_pdf_{MT_YEAR}_{item}_detail", lambda u=det: mt_pdf_lines(u)),
                              cached(f"mt_pdf_{MT_YEAR}_{item}_summary", lambda u=summ: mt_pdf_lines(u)))
            for code, h in parsed.items():
                hd = code[:3]
                if hd in units:
                    us, where = [hd], None
                elif re.fullmatch(r"00[1-7]", hd):
                    us, where = [u for u in units_known if region_of[u] == hd[2]], "Region " + hd[2] + " (several HDs: see FWP)"
                elif hd[0] in "1234567":
                    us, where = [u for u in units_known if region_of[u] == hd[0]], "District " + hd + ": several HDs in Region " + hd[0] + " (see FWP)"
                else:
                    continue
                desc = h["desc"]
                archery = bool(re.search(r"ARCHERY", desc, re.I))
                kind = "Mule deer" if re.search(r"\bMULE\b", desc) else "Whitetail" if re.search(r"\bWT\b", desc) else ""
                tot = h.get("total") or [sum(r[1] for v in h["res"].values() for r in v), sum(r[2] for v in h["res"].values() for r in v)]
                sumk = lambda k, i: sum(r[i] for r in h["res"].get(k, []))
                key = label.split()[0][0] + label.split()[-1][0] + "-" + code + ("-" + kind[:2].lower() if kind else "")
                note = re.sub(r"\b(MULE|WT|ARCHERY ONLY)\b", "", desc).strip(" ()") or None
                hunts[key] = {
                    "num": code, "name": label + (" (" + kind.lower() + ")" if kind else ""), "w": "archery" if archery else "rifle",
                    "method": "Archery only" if archery else "Any legal weapon", "dates": [],
                    "legal": ("Antlerless " + (kind.lower() or SPECIES_WORD[sp])) if " B " in " " + label + " " else (kind or SPECIES_WORD[sp].capitalize()) + ": see FWP regulations",
                    "who": None, "category": None, "permits": h.get("quota"), "units": us, "where": where,
                    "notes": ['FWP lists this as "' + note + '"'] if note else [], "url": MYFWP + "/fwpPub/drawingStatistics",
                    "draw": {"year": MT_YEAR, "apps": tot[0], "drew": tot[1], "odds": round(min(1, tot[1] / tot[0]), 4) if tot[0] else None,
                             "resApps": sumk("res", 1), "resDrew": sumk("res", 2), "nrApps": sumk("nr", 1), "nrDrew": sumk("nr", 2)},
                    "points": {k: h["res"][k] for k in ("res", "nr") if k in h["res"]}, "last": None}
                for u in us:
                    units[u]["hunts"].append(key)
        out[sp] = {"year": MT_YEAR, "agency": "FWP", "drawWord": "Permit and B license", "noGeneral": True,
                   "pointsWord": "bonus points", "links": MT_LINKS, "units": units, "hunts": hunts}
    return out


SPECIES_WORD = {"elk": "elk", "deer": "deer"}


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

def cutoff(rows):
    """Points needed in a preference-point draw: the lowest point level from which every level up drew at least
    half its applicants (so lucky random-draw winners lower down don't count). rows: [[points, applicants, drew]].
    None when no level drew half (or no rows)."""
    rows = sorted([r for r in rows or [] if r[1]], key=lambda r: r[0])
    cut = None
    for p, a, d in reversed(rows):
        if d / a >= 0.5:
            cut = p
        else:
            break
    return cut


def note_stale(data):
    """Flag hunts whose newest draw results are more than a year older than the rest, so old odds don't pass as current."""
    for h in data["hunts"].values():
        y = (h.get("draw") or {}).get("year")
        note = f"Latest draw results for this hunt are from {y}; the agency hasn't posted newer ones."
        if y and data.get("year") and y < data["year"] - 1 and note not in h["notes"]:
            h["notes"].append(note)


def write(name, data):
    add_flags(name[:2], data["units"], data["hunts"])
    note_stale(data)
    data = {"built": datetime.date.today().isoformat(), **data}
    path = os.path.join(SITE_DATA, name + ".json")
    with open(path, "w") as f:
        json.dump(data, f, separators=(",", ":"), ensure_ascii=False)
    n = sum(len(u["general"]) for u in data["units"].values())
    print(f"  wrote {os.path.relpath(path, ROOT)}: {n} unit seasons, {len(data['hunts'])} draw hunts, {os.path.getsize(path) // 1024} KB")


# ---------- Oregon (ODFW): controlled hunts from the harvest summaries, odds from the preference point draw reports ----------
OR_DRAW = [  # newest first; the first one that loads is used
    (2026, "https://myodfw.com/sites/default/files/2026-07/2026 {s} Preference Point Draw Report.pdf"),
    (2025, "https://myodfw.com/sites/default/files/2025-09/2025 {s} Preference Point Draw Report.pdf"),
    (2024, "https://www.dfw.state.or.us/resources/hunting/big_game/controlled_hunts/reports/docs/2024/2024 Preference Point Draw Report {s}.pdf"),
]
OR_LINKS = [{"t": "ODFW controlled hunts: how the draw works", "url": "https://myodfw.com/articles/controlled-hunt-navigation"},
            {"t": "ODFW harvest statistics", "url": "https://myodfw.com/articles/big-game-hunting-harvest-statistics"}]
OR_CODE = re.compile(r"^([A-Z]{0,3}\d{3}[A-Z]?[A-Z0-9]*(?:-\d+)?)$")


def or_read_report(path, year):
    """{hunt code: {tags, draw, points}} from one ODFW preference point draw report. Older reports list each hunt's
    point classes high to low with the summary line in the middle; newer ones put the summary first, then 0 points up."""
    import pdfplumber
    lines = []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            lines += (page.extract_text(x_tolerance=1.5, y_tolerance=2) or "").split("\n")
    items = []   # ("s", code, summary numbers, inline point row or None) or ("p", point row)
    for line in lines:
        t = line.split()
        while t and t[-1] == "Summary":   # header words that wrap onto a summary line
            t.pop()
        if not t:
            continue
        nums = []
        for x in reversed(t):
            if not x.isdigit():
                break
            nums.insert(0, int(x))
        if OR_CODE.match(t[0]) and len(nums) >= 10 and len(t) > len(nums) + 1:
            row = nums[-6:] if len(nums) >= 16 else None
            items.append(("s", t[0], nums[-16:-6] if row else nums[-10:], row, " ".join(t[1:len(t) - (16 if row else 10)])))
        elif len(t) == 6 and all(x.isdigit() for x in t):
            items.append(("p", [int(x) for x in t]))
        elif len(nums) == 6 and len(t) > 6 and not t[0][0].isdigit() and not OR_CODE.match(t[0]):
            items.append(("p", nums))   # a point row beside the wrapped end of a hunt name ("Habitat 2 0 1 0 0 0")
    # Which way do the point rows run? Count rises and falls between neighbouring rows.
    prs = [k[1][0] for k in items if k[0] == "p"]
    rising = sum(b > a for a, b in zip(prs, prs[1:])) > sum(b < a for a, b in zip(prs, prs[1:]))
    out, groups = {}, []
    if rising:   # summary, then its point rows from 0 up
        # A hunt's first point rows can sit a hair above its summary line, so the text puts them before it.
        # Points only rise within a hunt: a row lower than the one before starts the next hunt's rows.
        pending = []
        for k in items:
            if k[0] == "s":
                groups.append([k[1], sorted(pending + ([k[3]] if k[3] else []))])
                pending = []
            elif pending:   # a fall inside pending rows means they belonged to a summary line we couldn't read
                pending = pending + [k[1]] if k[1][0] > pending[-1][0] else [k[1]]
            elif groups and (not groups[-1][1] or k[1][0] > groups[-1][1][-1][0]):
                groups[-1][1].append(k[1])
            else:
                pending = [k[1]]
    else:        # point rows run high to low around the summary line; a rise in points starts the next hunt
        blocks, owner = [], []
        for k in items:
            if k[0] == "s":
                if k[3] and blocks and owner[-1] is None and blocks[-1] and k[3][0] < blocks[-1][-1][0]:
                    blocks[-1].append(k[3])
                elif k[3]:
                    blocks.append([k[3]]); owner.append(None)
                if not blocks or owner[-1] is not None:
                    blocks.append([]); owner.append(None)
                owner[-1] = k[1]
            else:
                r = k[1]
                if blocks and (not blocks[-1] or r[0] < blocks[-1][-1][0]):
                    blocks[-1].append(r)
                else:
                    blocks.append([r]); owner.append(None)
        groups = [[o, b] for o, b in zip(owner, blocks) if o]
    for k in items:
        if k[0] == "s":
            tags, ra, rd, na, nd, ta, td = k[2][:7]
            out[k[1]] = {"name": k[4], "tags": tags, "draw": {"year": year, "apps": ta, "drew": td, "odds": round(td / ta, 4) if ta else None,
                                                "resApps": ra, "resDrew": rd, "nrApps": na, "nrDrew": nd}}
    for code, b in groups:
        if code not in out:
            continue
        # The point rows cover the preference point draw (75% of tags). The rest go to a random draw of everyone
        # still in, so spread those evenly over the applicants each class had left: an estimate of overall odds.
        dr = out[code]["draw"]
        # Check the rows against the hunt's own totals; a row put under the wrong hunt shows up here, and wrong
        # point tables are worse than none.
        ok = lambda got, want: abs(got - want) <= max(2, 0.02 * want)
        if not (ok(sum(r[2] for r in b), dr["resApps"]) and ok(sum(r[4] for r in b), dr["nrApps"])):
            continue
        p1 = sum(rd + nd for p, a, ra, rd, na, nd in b)
        left = dr["apps"] - p1
        q = max(0.0, min(1.0, (dr["drew"] - p1) / left)) if left > 0 else 0.0
        est = lambda apps, drew: min(apps, round(drew + (apps - drew) * q))
        out[code]["points"] = {"res": sorted([[p, ra, est(ra, rd)] for p, a, ra, rd, na, nd in b if ra]),
                               "nr": sorted([[p, na, est(na, nd)] for p, a, ra, rd, na, nd in b if na])}
        # everyone who applied drew (points or random): no points needed, whatever the points phase alone shows
        allin = lambda k: dr[k + "Apps"] and dr[k + "Drew"] >= dr[k + "Apps"]
        out[code]["cut"] = {"res": 0 if allin("res") else cutoff([[p, ra, rd] for p, a, ra, rd, na, nd in b]),
                            "nr": 0 if allin("nr") else cutoff([[p, na, nd] for p, a, ra, rd, na, nd in b])}
    return out


def or_draw_report(sp):
    """Every reachable ODFW draw report for a species, newest first: [(year, {hunt code: ...})]."""
    import urllib.parse
    import urllib.request
    label = "Elk" if sp == "elk" else "Buck Deer"
    reps = []
    for year, pat in OR_DRAW:
        url = pat.format(s=label)
        path = os.path.join(CACHE, "or", f"draw_{year}_{sp}.pdf")
        try:
            if not os.path.exists(path):
                os.makedirs(os.path.dirname(path), exist_ok=True)
                req = urllib.request.Request(urllib.parse.quote(url, safe=":/"), headers={"User-Agent": "elk-planner data build"})
                with urllib.request.urlopen(req, timeout=180) as r:
                    data = r.read()
                if not data.startswith(b"%PDF"):
                    raise RuntimeError("not a PDF")
                with open(path, "wb") as f:
                    f.write(data)
            rep = or_read_report(path, year)
        except Exception as e:
            print(f"  note: ODFW {year} {sp} draw report not read: {e}")
            continue
        print(f"  ODFW {year} {sp} draw report: {len(rep)} hunts, {sum(1 for h in rep.values() if h.get('points'))} with point classes")
        reps.append((year, rep))
    return reps


def or_build_all(datas):
    out = {}
    for sp, d in datas.items():
        with open(os.path.join(CACHE, f"or_{sp}_hunts.json")) as f:
            rows = json.load(f)
        known = {u["unit"] for u in d["units"]}
        reps = or_draw_report(sp)
        dyear = reps[0][0] if reps else None
        last_y = {w: max(r["year"] for r in rows if r["w"] == w) for w in {r["w"] for r in rows}}
        cur = [r for r in rows if r["year"] == last_y[r["w"]]]
        units = {u: {"general": [], "hunts": [], "notes": [], "url": None, "flags": []} for u in known}
        hunts = {}
        wlabel = {"archery": "Archery", "muzzleloader": "Muzzleloader", "rifle": "Any legal weapon"}
        for r in cur:
            u = r["unit"]
            if u not in units:
                continue
            if r["sec"] == "g":
                if not any(g["tag"] == r["hunt"] and g["w"] == r["w"] for g in units[u]["general"]):
                    units[u]["general"].append({"w": r["w"], "method": wlabel[r["w"]], "open": None, "close": None, "legal": None, "who": None,
                                                "notes": [], "where": None, "tag": r["hunt"] + " (general season)", "url": OR_LINKS[1]["url"]})
                continue
            tok = r["hunt"].split()
            if not tok or not OR_CODE.match(tok[0]):
                continue   # general-tag holders listed inside a controlled area ("Western General Bow Elk w/ 218R")
            code, name = tok[0], " ".join(tok[1:]) or tok[0]
            v = r["v"]
            h = hunts.setdefault(code, {"num": code, "name": name, "w": r["w"], "method": wlabel[r["w"]], "dates": [], "legal": None, "who": None,
                                        "category": None, "permits": None, "units": [], "where": None, "notes": [], "url": OR_LINKS[0]["url"],
                                        "draw": None, "last": {"year": r["year"], "hunters": 0, "harvest": 0, "males": 0, "antlerless": 0}})
            if u not in h["units"]:
                h["units"].append(u)
            h["last"]["hunters"] += v[0]
            h["last"]["harvest"] += v[4]
            h["last"]["males"] += v[3]
            h["last"]["antlerless"] += v[2]
            if code not in units[u]["hunts"]:
                units[u]["hunts"].append(code)
        for code, h in hunts.items():
            L = h["last"]
            if sp == "elk":
                h["category"] = "Antlerless" if L["antlerless"] > L["males"] else "Antlered"
            else:
                h["category"] = "Antlered"
            h["legal"] = h["category"]
            if re.search(r"youth", h["name"], re.I):
                h["who"] = "Youth"
            h["last"] = {"year": L["year"], "hunters": L["hunters"], "harvest": L["harvest"],
                         "success": round(L["harvest"] / L["hunters"], 3) if L["hunters"] else None}
            dr = next((rep[code] for _, rep in reps if code in rep), None)   # newest draw that had this hunt
            if reps and code not in reps[0][1]:
                h["notes"].append(f"Not in ODFW's {reps[0][0]} draw: this hunt was dropped or replaced (Eastern Oregon buck hunts moved to Deer Hunt Areas in 2026).")
            if dr:
                h["permits"] = dr["tags"]
                h["draw"] = dr["draw"]
                if dr.get("points"):
                    h["points"] = dr["points"]
            cut = {who: {str(y): rep[code]["cut"][who] for y, rep in reps if code in rep and "cut" in rep[code]} for who in ("res", "nr")}
            cut = {who: v for who, v in cut.items() if v}
            if cut:
                h["cut"] = cut
        # Hunts in the newest draw that had no harvest yet (new hunts, such as the 2026 Eastern Oregon Deer Hunt Areas)
        for code, dr in (reps[0][1].items() if reps else []):
            if code in hunts:
                continue
            w = "archery" if re.search(r"\dR\d?$", code) else "muzzleloader" if re.search(r"\dM\d?$", code) else "rifle"
            hunts[code] = {"num": code, "name": dr["name"] or code, "w": w, "method": wlabel[w], "dates": [], "legal": None,
                           "who": "Youth" if re.search(r"youth", dr["name"], re.I) else None, "category": "Antlered" if sp == "deer" else None,
                           "permits": dr["tags"], "units": [], "where": "New hunt area: see ODFW's map for its boundary.", "notes": [],
                           "url": OR_LINKS[0]["url"], "draw": dr["draw"], "last": None, **({"points": dr["points"]} if dr.get("points") else {})}
        # Every season on record for each hunt: harvest from the summaries (2015 on), draws from the reports read
        ti = 10 if sp == "elk" else 8
        for r in rows:
            if r["sec"] != "c":
                continue
            tok = r["hunt"].split()
            if not tok or tok[0] not in hunts:
                continue
            e = hunts[tok[0]].setdefault("hist", {}).setdefault(str(r["year"]), {"h": 0, "k": 0, "m": 0})
            v = r["v"]
            e["h"] += v[0]; e["k"] += v[4]; e["m"] += v[3]
            if v[ti] is not None:
                e["t"] = e.get("t", 0) + v[ti]
        for year, rep in reps:
            for code, dr in rep.items():
                if code in hunts:
                    d = dr["draw"]
                    hunts[code].setdefault("hist", {}).setdefault(str(year), {}).update(
                        {"a": d["apps"], "d": d["drew"], "ra": d["resApps"], "rd": d["resDrew"], "na": d["nrApps"], "nd": d["nrDrew"]})
        add_flags("or", units, hunts)
        out[sp] = {"year": dyear or max(last_y.values()), "harvestYear": max(last_y.values()), "agency": "ODFW", "drawWord": "Controlled hunt", "pointsWord": "preference points",
                   "links": OR_LINKS, "units": units, "hunts": hunts,
                   "note": "Odds by points are estimates: ODFW reports the preference point draw (75% of tags) by point class, and the other 25% go to a random draw of everyone left, spread evenly here."}
    return out


# ---------- Wyoming (WGFD): limited quota licenses by hunt area and type, odds from WGFD's demand reports ----------

# WGFD media ids for each draw's demand report (wgfd.wyo.gov "Draw Results & Odds"): nonresident regular and special
# preference point and random draws, the resident draw, and the cow/calf (doe/fawn) draws. Add the next year's ids
# at the top when WGFD posts them (May-June).
WY_DRAW = {
    2026: {"elk": {"pp": 33777, "spp": 33776, "rnd": 33779, "srnd": 33778, "res": 33894, "cc": 33772, "rescc": 33892},
           "deer": {"pp": 33882, "spp": 33884, "rnd": 33883, "srnd": 33885, "res": 33886, "cc": 33877, "rescc": 33879}},
    2025: {"elk": {"pp": 32451, "spp": 32452, "rnd": 32449, "srnd": 32450, "res": 32697, "cc": 32453, "rescc": 32695},
           "deer": {"pp": 32698, "spp": 32700, "rnd": 32699, "srnd": 32701, "res": 32706, "cc": 32702, "rescc": 32707}},
    2024: {"elk": {"pp": 30130, "spp": 30128, "rnd": 30129, "srnd": 30127, "res": 30448, "cc": 30131, "rescc": 30446},
           "deer": {"pp": 30442, "spp": 30438, "rnd": 30443, "srnd": 30439, "res": 30445, "cc": 30444, "rescc": 30449}},
    2023: {"elk": {"pp": 23996, "spp": 23997, "rnd": 23994, "srnd": 23995, "res": 24480, "cc": 23998, "rescc": 24481},
           "deer": {"pp": 24491, "spp": 27416, "rnd": 24489, "srnd": 24490, "res": 24482, "cc": 27417, "rescc": 24483}},
    2022: {"elk": {"pp": 22215, "spp": 22213, "rnd": 22216, "srnd": 22218, "res": 22334, "cc": 22217, "rescc": 22333},
           "deer": {"pp": 22329, "spp": 22330, "rnd": 22326, "srnd": 22327, "res": 22328, "cc": 22331, "rescc": 22332}},
    2021: {"elk": {"pp": 19831, "spp": 19832, "rnd": 19829, "srnd": 19830, "res": 19971, "cc": 19804, "rescc": 19976},
           "deer": {"pp": 19957, "spp": 19965, "rnd": 19956, "srnd": 19958, "res": 19968, "cc": 19978, "rescc": 19986}},
}
WY_LINKS = [{"t": "WGFD draw results and odds", "url": "https://wgfd.wyo.gov/hunting-trapping/draw-results-odds"},
            {"t": "WGFD hunt planner", "url": "https://wgfd.wyo.gov/hunting-trapping/hunt-planner"},
            {"t": "WGFD application dates", "url": "https://wgfd.wyo.gov/hunting-trapping/apply-for-licenses"}]
WY_HEAD = re.compile(r"^([0-9]{3}|[A-Z])\s+(\d|REGION)\s+([A-Za-z].*?)\s+(\d+)\s+(.*)$")
WY_FIX = {  # WGFD's reports cut descriptions at 20 characters; restrictions cut off point to the regulations
    "ANTLERED MULE DEER O": "Antlered mule deer", "ANTLERED MULE DEER F": "Antlered mule deer (restricted: see WGFD)",
    "ANY WHITE-TAILED DEE": "Any white-tailed deer", "ANY WHITE-TAILED": "Any white-tailed deer",
    "DOE OR FAWN WHITE-TA": "Doe or fawn white-tailed deer", "DOE OR FAWN VALID ON": "Doe or fawn (part of the area: see WGFD)",
    "DOE OR FAWN VALID WE": "Doe or fawn (part of the area: see WGFD)", "ANY DEER OFF NATIONA": "Any deer off national forest",
    "ANY ELK, ARCHERY ONL": "Any elk, archery only", "ANY ELK ARCHERY": "Any elk, archery only", "LIMITED QUOTA, ANY E": "Any elk",
    "ANTLERED ELK FOUR (4": "Antlered elk with 4+ points on a side", "ANTLERED ELK FIVE (5": "Antlered elk with 5+ points on a side",
    "ANTELERED ELK FIVE": "Antlered elk with 5+ points on a side", "ANTLERLESS ELK, ARCH": "Antlerless elk, archery only",
    "ANTLERLESS ELK; THE": "Antlerless elk (restricted: see WGFD)", "ANY ELK NORTH AND EA": "Any elk (part of the area: see WGFD)",
    "ANY ELK SOUTH AND WE": "Any elk (part of the area: see WGFD)", "COW OR CALF; THAT PO": "Cow or calf (part of the area: see WGFD)",
    "COW OR CALF; THE SNA": "Cow or calf (part of the area: see WGFD)"}


def wy_pdf(year, sp, kind):
    import urllib.request
    path = os.path.join(CACHE, "wy", f"draw_{year}_{sp}_{kind}.pdf")
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        req = urllib.request.Request(f"https://wgfd.wyo.gov/media/{WY_DRAW[year][sp][kind]}/download", headers={"User-Agent": "elk-planner data build"})
        with urllib.request.urlopen(req, timeout=180) as r:
            data = r.read()
        if not data.startswith(b"%PDF"):
            raise RuntimeError("not a PDF")
        with open(path, "wb") as f:
            f.write(data)
    import pdfplumber
    lines = []
    with pdfplumber.open(path) as pdf:
        for page in pdf.pages:
            lines += (page.extract_text() or "").split("\n")
    return lines


def wy_key(area, typ):
    return ("Gen-" + area) if typ == "REGION" else f"{int(area)}-{int(typ)}"


def wy_random(lines):
    """{hunt key: (desc, quota, first-choice applicants)} from a random-draw demand report."""
    out = {}
    for line in lines:
        m = WY_HEAD.match(line.strip())
        if not m:
            continue
        nums = m.group(5).split()
        if len(nums) != 3 or not all(x.isdigit() for x in nums):
            continue
        out[wy_key(m.group(1), m.group(2))] = (m.group(3).rstrip(" ;").upper(), int(m.group(4)), int(nums[0]))
    return out


def wy_pp(lines):
    """{hunt key: (desc, quota, [[points, applicants, drew]], issued)} from a preference point demand report. Levels
    written "< N" are parties whose averaged points fall between N-1 and N (kept as N-0.5); the last row of each
    hunt lumps everyone below the cut (kept as 0 points)."""
    out, cur = {}, None
    row = re.compile(r"^(\d+)\s+(?:(\d+)\s+)?(<=|<)?\s*(\d+)\s+(\d+)\s+([\d.]+)%$")
    for line in lines:
        t = line.strip()
        m = WY_HEAD.match(t)
        if m and re.search(r"%$", t):
            cur = wy_key(m.group(1), m.group(2))
            out[cur] = [m.group(3).rstrip(" ;").upper(), int(m.group(4)), []]
            t = m.group(5)
        elif not cur:
            continue
        r = row.match(t) if not m else re.match(r"^(\d+)\s+(<=|<)?\s*(\d+)\s+(\d+)\s+([\d.]+)%$", t)
        if not r:
            continue
        if m:   # first row: issued, points, applicants, odds
            issued, lt, pts, apps = int(r.group(1)), r.group(2), int(r.group(3)), int(r.group(4))
        else:   # later rows: quota left, [issued], points, applicants, odds
            issued, lt, pts, apps = int(r.group(2) or 0), r.group(3), int(r.group(4)), int(r.group(5))
        p = pts if not lt else (pts - 0.5 if lt == "<" else pts)
        out[cur][2].append([p, apps, issued, lt])
    res = {}
    for k, (desc, quota, rows) in out.items():
        if rows and rows[-1][3] and rows[-1][2] == 0:     # "everyone below the cut" lump
            rows[-1][0] = 0
        lv = collections.defaultdict(lambda: [0, 0])
        for p, a, d, _ in rows:
            lv[p][0] += a
            lv[p][1] += d
        res[k] = (desc, quota, sorted([p, a, d] for p, (a, d) in lv.items() if a), sum(d for _, _, d, _ in rows))
    return res


def wy_year(year, sp, lines=None):
    """{hunt key: {desc, quota, res: (apps, drew), nr: (apps, drew), nrs: (apps, drew), points: {nr, nrs}}} for one year.
    lines(kind) gives a report's text lines (default: WGFD's current site via WY_DRAW); a missing report reads as empty."""
    lines = lines or (lambda k: wy_pdf(year, sp, k))
    R = {k: wy_random(lines(k)) for k in ("rnd", "srnd", "res", "cc", "rescc")}
    P = {k: wy_pp(lines(k)) for k in ("pp", "spp")}
    keys = set().union(*R.values(), *P.values())
    out = {}
    for k in keys:
        h = {"desc": None, "quota": 0, "points": {}}
        for src in (P["pp"], P["spp"], R["rnd"], R["srnd"], R["res"], R["cc"], R["rescc"]):
            if k in src and not h["desc"]:
                h["desc"] = src[k][0]
        # Residents: a random draw. First-choice odds are quota ÷ first-choice applicants.
        for rk in ("res", "rescc"):
            if k in R[rk]:
                _, q, a = R[rk][k]
                h["quota"] += q
                h["res"] = (a, min(q, a))
        if k in R["cc"]:   # cow/calf and doe/fawn quotas are shared: the nonresident figure is a cap within the resident one
            _, q, a = R["cc"][k]
            h["quota"] = max(h["quota"], q) if k in R["rescc"] else h["quota"] + q
            h["nr"] = (a, min(q, a))
        # Nonresidents (regular and special): 75% of the quota by points, then 25% at random among everyone left.
        for pk, rk, nk in (("pp", "rnd", "nr"), ("spp", "srnd", "nrs")):
            pp, rn = P[pk].get(k), R[rk].get(k)
            if not pp and not rn:
                continue
            pq, rows, issued = (pp[1], pp[2], pp[3]) if pp else (0, [], 0)
            rq, ra = (rn[1], rn[2]) if rn else (0, 0)
            h["quota"] += pq + rq
            pa = sum(a for _, a, _ in rows)
            left = ra
            rd = min(rq, ra)
            qr = rd / left if left else 0.0
            apps = max(pa, issued + ra)
            h[nk] = (apps, issued + rd)
            if rows:
                h["points"][nk] = [[p, a, min(a, round(d + (a - d) * qr))] for p, a, d in rows]
                h.setdefault("cut", {})[nk] = cutoff(rows)
        out[k] = h
    return out


def wy_name(desc, sp):
    d = WY_FIX.get(desc.strip(), None) or desc.strip().rstrip(";,").capitalize()
    d = re.sub(r"\bwhite-tailed\b", "white-tailed", d, flags=re.I)
    return d


def wy_build_all(datas):
    out = {}
    for sp, d in datas.items():
        units_known = {u["unit"] for u in d["units"]}
        zone_units = collections.defaultdict(list)
        for u in d["units"]:
            if u.get("zone"):
                zone_units[u["zone"].split()[-1]].append(u["unit"])
        try:
            with open(os.path.join(CACHE, f"wy_{sp}_types.json")) as f:
                types = json.load(f)
        except OSError:
            types = []
        years = sorted(WY_DRAW, reverse=True)
        draws = {}
        for y in years:
            try:
                draws[y] = wy_year(y, sp)
                print(f"  WGFD {y} {sp} draw: {len(draws[y])} licenses")
            except Exception as e:
                print(f"  note: WGFD {y} {sp} draw reports not read: {e}")
        hist_draws = {}
        try:
            with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "seed", "wy_history.json")) as f:
                hist_draws = {int(y): v for y, v in json.load(f).get("draws", {}).get(sp, {}).items() if int(y) not in draws}
        except OSError:
            pass
        dyear = max(draws)
        cur = draws[dyear]
        hy = max((t["year"] for t in types), default=None)
        units = {u: {"general": [], "hunts": [], "notes": [], "url": "https://wgfd.wyo.gov/hunting-trapping/hunt-planner", "flags": []} for u in units_known}
        for t in types:
            if t["year"] == hy and t["kind"] == "gen" and t["area"] in units and not units[t["area"]]["general"]:
                units[t["area"]]["general"].append({"w": "", "method": "General license", "open": None, "close": None, "legal": None, "who": None,
                                                    "notes": ["Residents buy a general license OTC. Nonresidents draw a general license for the region this area is in."],
                                                    "where": None, "tag": "General license", "url": WY_LINKS[1]["url"]})
        hunts = {}
        for k, h in cur.items():
            if k.startswith("Gen-"):
                reg = k[4:]
                us = [u for u in zone_units.get(reg, []) if units[u]["general"]]   # not valid in limited quota areas
                if not us:
                    continue
                name, legal, w = f"Region {reg} general license (nonresidents)", ("Any elk" if sp == "elk" else "Any deer") + " in the region's general-season areas: see WGFD regulations", "rifle"
                where = f"General-season areas in Region {reg}"
            else:
                a, ty = k.split("-")
                if a not in units:
                    continue
                us, where = [a], None
                name = f"Area {a} Type {ty}"
                legal = wy_name(h["desc"] or "", sp)
                w = "archery" if re.search(r"ARCHERY", h["desc"] or "", re.I) else "rifle"
            anterless = re.search(r"ANTLERLESS|COW|DOE|FAWN", h["desc"] or "", re.I)
            res, nr = h.get("res", (0, 0)), h.get("nr", (0, 0))
            apps, drew = res[0] + nr[0], res[1] + nr[1]
            notes = []
            if h.get("nrs"):
                sa, sd = h["nrs"]
                notes.append(f"Nonresident special (higher fee) license: {sd} of {sa} first-choice applicants drew in {dyear}"
                             + (f" ({round(100 * sd / sa)}%)." if sa else "."))
            hunts[k] = {"num": ("Region " + k[4:]) if k.startswith("Gen-") else f"{k.split('-')[0]} Type {k.split('-')[1]}",
                        "name": "General license (nonresidents)" if k.startswith("Gen-") else legal,
                        "w": w, "method": "Archery only" if w == "archery" else "Any legal weapon", "dates": [], "legal": legal, "who": None,
                        "category": "Antlerless" if anterless else "Antlered", "permits": h["quota"] or None, "units": us, "where": where,
                        "notes": notes, "url": WY_LINKS[1]["url"],
                        "draw": {"year": dyear, "apps": apps, "drew": drew, "odds": round(drew / apps, 4) if apps else None,
                                 "resApps": res[0], "resDrew": res[1], "nrApps": nr[0], "nrDrew": nr[1]},
                        "last": None}
            if h["points"].get("nr"):
                hunts[k]["points"] = {"nr": h["points"]["nr"]}
            cut = {str(y): draws[y][k]["cut"]["nr"] for y in sorted(draws) if k in draws[y] and "nr" in draws[y][k].get("cut", {})}
            if cut:
                hunts[k]["cut"] = {"nr": cut}
            for u in us:
                units[u]["hunts"].append(k)
        # Harvest by license type (WGFD's harvest reports), the most recent season and every season on record
        for t in types:
            if t["kind"] != "type":
                continue
            k = f"{int(t['area'])}-{t['type']}"
            if k not in hunts:
                continue
            wt = re.search(r"WHITE", hunts[k]["legal"] or "", re.I)
            if sp == "deer" and (t["tab"] == "wt") != bool(wt):
                continue
            male = t["harv"][0] + (t["harv"][1] if sp == "elk" else 0)
            e = hunts[k].setdefault("hist", {}).setdefault(str(t["year"]), {"h": 0, "k": 0, "m": 0})
            e["h"] += int(t["act"]); e["k"] += int(t["harv"][-1]); e["m"] += int(male)
        for k, h in hunts.items():
            hs = h.get("hist") or {}
            if hs:
                y = max(hs)
                e = hs[y]
                h["last"] = {"year": int(y), "hunters": e["h"], "harvest": e["k"], "success": round(e["k"] / e["h"], 3) if e["h"] else None}
        for y, rp in hist_draws.items():   # older draws (Internet Archive copies of WGFD's reports): odds history only
            for k, e in rp.items():
                if k in hunts:
                    hunts[k].setdefault("hist", {}).setdefault(str(y), {}).update(e)
        for y, rep in draws.items():
            for k, x in rep.items():
                if k in hunts:
                    res, nr = x.get("res", (0, 0)), x.get("nr", (0, 0))
                    hunts[k].setdefault("hist", {}).setdefault(str(y), {}).update(
                        {"a": res[0] + nr[0], "d": res[1] + nr[1], "ra": res[0], "rd": res[1], "na": nr[0], "nd": nr[1]})
        out[sp] = {"year": dyear, "harvestYear": hy, "agency": "WGFD", "drawWord": "Limited quota license", "pointsWord": "preference points",
                   "links": WY_LINKS, "units": units, "hunts": hunts,
                   "note": ("Odds are for first choice. Residents draw at random. Nonresident odds by points are estimates: WGFD reports "
                            "the preference point draw (75% of licenses) by point level, and the other 25% go to a random draw of everyone "
                            "left, spread evenly here. Special (higher fee) nonresident licenses are drawn separately.")}
    return out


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
            elif st == "mt":
                for sp, r in mt_build_all(datas).items():
                    write(f"mt-{sp}-regs", r)
            elif st == "or":
                for sp, r in or_build_all(datas).items():
                    write(f"or-{sp}-regs", r)
            elif st == "wy":
                for sp, r in wy_build_all(datas).items():
                    write(f"wy-{sp}-regs", r)
        except Exception as e:  # agency site down: keep the last files
            print(f"  WARNING: {st} seasons and rules not rebuilt, keeping the existing files:", e)


if __name__ == "__main__":
    import sys
    build(sys.argv[1:] or None)
