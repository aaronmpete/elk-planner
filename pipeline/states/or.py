"""Oregon: ODFW harvest estimates by wildlife management unit (elk and buck deer, 2019 on) and ODFW's
wildlife management unit boundaries.

Harvest: ODFW's yearly "Estimated Harvest by Zone, Wildlife Management Unit and Hunt" PDFs (from mandatory
harvest reporting), one per species and weapon. Each lists every controlled hunt and general season by unit.
The planner shows general seasons (OTC tags); controlled hunts go to the draw view (regs.py).
Boundaries: ODFW_Admin/WildlifeManagementUnits on nrimp.dfw.state.or.us.
"""
import collections
import copy
import os
import re
import urllib.parse
import urllib.request

from common import (CACHE, arcgis_query, cached, d3_geometry, federal_lands, harvest_row, public_shares,
                    write_state)

WMU = "https://nrimp.dfw.state.or.us/arcgis/rest/services/ODFW_Admin/WildlifeManagementUnits/MapServer/0/query"
FIRST_YEAR = 2015
LAST_YEAR = 2025   # bump when ODFW posts the next year's harvest summaries (and add its file names below)
OLD = "https://www.dfw.state.or.us/resources/hunting/big_game/controlled_hunts/docs/hunts_summary_reports/"
NEW = "https://myodfw.com/sites/default/files/"
STD = {("elk", "archery"): "Elk_Archery", ("elk", "muzzleloader"): "Elk_Muzzleloader", ("elk", "rifle"): "Elk_Any_Legal_Weapon",
       ("deer", "archery"): "Buck_Deer_Archery", ("deer", "muzzleloader"): "Buck_Deer_Muzzleloader", ("deer", "rifle"): "Buck_Deer_Any_Legal_Weapon"}


def pdf_url(year, sp, w):
    """ODFW's file name for one harvest summary. The naming changes most years."""
    if year <= 2018:
        E = sp == "elk"
        if year == 2018:
            n = {("elk", "archery"): "Archery Elk", ("elk", "muzzleloader"): "Muzzleloader Elk", ("elk", "rifle"): "Elk Rifle",
                 ("deer", "archery"): "Archery Deer", ("deer", "muzzleloader"): "Muzzleloader Deer", ("deer", "rifle"): "100 Series Deer"}[(sp, w)]
            return OLD + f"2018/2018_{n} Harvest.pdf"
        kind = {"archery": "Archery", "muzzleloader": "Muzzleloader", "rifle": "Rifle"}[w]
        if year == 2015:
            if not E and w == "rifle":
                return OLD + "2015_100_Series_Deer_Est_Harvest.pdf"
            return OLD + f"2015_{kind}_{'Elk' if E else 'Deer'}_Est_Harvest.pdf"
        tail = "_100_Series" if (not E and w == "rifle") else ""
        return OLD + f"{year}_{kind}_{'Elk' if E else 'Deer'}_Harvest_Est{tail}.pdf"
    if year >= 2025:
        return NEW + "2026-04/" + STD[(sp, w)] + "_Harvest_Summary.pdf"
    if year == 2024:
        return OLD + "2024/" + STD[(sp, w)] + "_Harvest_Summary.pdf"
    if year >= 2021:
        n = STD[(sp, w)].replace("_", " ")
        return OLD + f"{year}/{year} {n} Harvest Summary.pdf"
    if year == 2020:
        n = {"archery": "Archery", "muzzleloader": "ML", "rifle": "ALW"}[w]
        return OLD + f"2020/2020 {'Elk' if sp == 'elk' else 'Buck Deer'} {n} Harvest Summary.pdf"
    n = {"archery": "Archery", "muzzleloader": "Muzzleloader", "rifle": "Rifle"}[w]
    return OLD + f"2019/2019 {n} {'Elk' if sp == 'elk' else 'Buck Deer'} Harvest.pdf"


def fetch_pdf(url):
    os.makedirs(os.path.join(CACHE, "or"), exist_ok=True)
    path = os.path.join(CACHE, "or", re.sub(r"[^A-Za-z0-9._-]", "_", url.split("/files/")[-1].split("reports/")[-1]))
    if not os.path.exists(path):
        req = urllib.request.Request(urllib.parse.quote(url, safe=":/"), headers={"User-Agent": "elk-planner data build"})
        with urllib.request.urlopen(req, timeout=180) as r:
            data = r.read()
        if not data.startswith(b"%PDF"):
            raise RuntimeError("not a PDF: " + url)
        with open(path, "wb") as f:
            f.write(data)
    return path


# ---------- reading the PDFs ----------
ZONES = {"NORTHWEST", "SOUTHWEST", "NORTHEAST", "CENTRAL", "COLUMBIA", "SOUTHEAST", "SOUTH CENTRAL", "HIGH DESERT"}
NUM = re.compile(r"^(-|[\d,]+(\.\d+)?)$")
PCT = re.compile(r"^\d+%$")
SKIP = re.compile(r"(Estimated|Harvest Survey|^DRAFT|^\(continued\)|^Reports\.|Season/T|^Seas\b|^Season$|^Type$|^Zone|^Unit$|"
                  r"^Name$|^Hunters|^Days|^Hunted|^Total|^Bulls|^Bucks|Grand T ?otal|Zone T ?otal|^\.$|^\d+$|^Harvest$|Total Spike)")


def norm(s):
    s = s.upper().replace("MOUNTAIN", "MTN").replace("MT.", "MTN").replace("'", "").replace(".", "")
    s = re.sub(r"\bMT\b", "MTN", s)
    return re.sub(r"\s+", " ", s).strip()


def reader(names):
    alias = {norm(v): k for k, v in names.items()}
    alias.update({"MTN EMILY": "54", "MOUNT EMILY": "54", "STEENS": "69", "MURDERERS CR": "46", "CATHERINE CR": "53",
                  "PINE CR": "62", "EVANS CR": "29", "SNAKE RVR": "59", "UPPER DESCHUTES": "34"})
    keys = sorted(alias, key=len, reverse=True)

    def match(text):
        t = norm(text)
        for k in keys:
            if t == k or t.startswith(k + " "):
                return alias[k], len(k.split())
        return None, 0
    return match


def schema(year, sp):
    """(number of columns before the %, index of the harvest total among them, function to the standard layout).
    Standard: elk [hunters, days, antlerless, bulls, total, spike, 2pt, 3pt, 4pt, 5pt, 6+pt];
    deer [hunters, days, antlerless, bucks, total, spike, 2pt, 3pt, 4+pt]. Unknown values are None."""
    E = sp == "elk"
    if year >= 2019:
        return (11 if E else 9), 4, lambda v: v
    if year == 2018:   # hunters, days, antlerless, males, total (no point classes)
        return 5, 4, lambda v: v + [None] * (6 if E else 4)
    if E:              # 2015-2017: hunters, antlerless, bulls, spike, 2, 3, 4, 5, 6+, total (no days)
        return 10, 9, lambda v: [v[0], None, v[1], v[2], v[9]] + (v[3:9] if any(v[3:9]) or not v[2] else [None] * 6)
    return 8, 7, lambda v: [v[0], None, v[1], v[2], v[7]] + (v[3:7] if any(v[3:7]) or not v[2] else [None] * 4)


def parse(path, n, match, tot_i=4):
    """Rows {sec, zone, unit, hunt, v, pct} from one harvest summary; n = number columns before the % column."""
    from pypdf import PdfReader
    lines = [l.replace("\xa0", " ").strip() for p in PdfReader(path).pages for l in p.extract_text().split("\n")]
    out, sec, unit, zone, pend = [], None, None, "", []
    for l in lines:
        if not l:
            continue
        toks = l.split()
        m = re.match(r"^(Controlled|General)\s+([A-Za-z][A-Za-z ]*?)(\s+[\d,.\s%-]*)?$", l)
        if m and norm(m.group(2)) in ZONES:   # "General Northwest 35,370 ..." : section and zone on one line
            sec, unit, pend, zone = ("c" if m.group(1) == "Controlled" else "g"), None, [], norm(m.group(2)).title()
            continue
        if re.match(r"^Controlled\b", l) and len(toks) <= 2:
            sec, unit, pend = "c", None, []
            continue
        if re.match(r"^General\b", l) and (len(toks) <= 2 or all(NUM.match(t) or PCT.match(t) for t in toks[1:])):
            sec, unit, pend = "g", None, []
            continue
        if SKIP.search(l):
            continue
        if not PCT.match(toks[-1]):
            pend = (pend + [l])[-4:]
            continue
        nums, i = [], len(toks) - 2
        while i >= 0 and NUM.match(toks[i]) and len(nums) < n:
            nums.insert(0, toks[i])
            i -= 1
        pre = toks[:i + 1]
        if len(nums) == n - 1 and pre:
            # a tag code or word glued to the hunter count ("w/ 119A83", "Tag4435"): keep the split whose
            # success (harvest / hunters) matches the printed percent
            pc = int(toks[-1][:-1])
            tot = float(nums[tot_i - 1].replace(",", "")) if nums[tot_i - 1] != "-" else 0   # nums is one short here
            w = pre[-1]
            for k in range(len(w) - 1, 0, -1):
                if w[k:].isdigit() and re.search(r"[A-Za-z]", w[:k]) and int(w[k:]) and abs(round(100 * tot / int(w[k:])) - pc) <= 1:
                    pre[-1] = w[:k]
                    nums.insert(0, w[k:])
                    break
        if len(nums) != n:
            pend = []
            continue
        vals = [0 if v == "-" else round(float(v.replace(",", ""))) for v in nums]
        text = " ".join(pre)
        joined = [x for x in pend]
        pend = []
        if norm(text) in ZONES:
            zone = norm(text).title()
            continue
        # unit names wrap over lines ("Stott" / "Mountain", "De-" / "schutes"); zone headers may sit above them
        u, nw, words = None, 0, text
        for s in range(len(joined) + 1):
            head = ""
            for x in joined[s:]:
                head = head[:-1] + x if head.endswith("-") else (head + " " + x).strip()
            cand = (head[:-1] + text if head.endswith("-") else (head + " " + text)).strip()
            u, nw = match(cand)
            if u:
                for x in joined[:s]:
                    if norm(x) in ZONES:
                        zone = norm(x).title()
                words = cand
                break
        if not u:
            for x in joined:
                if norm(x) in ZONES:
                    zone = norm(x).title()
        if u:
            unit = u
            hunt = " ".join(words.split()[nw:])
        else:
            hunt = text
        if unit is None:
            continue
        out.append({"sec": sec, "zone": zone, "unit": unit, "hunt": hunt.strip(), "v": vals, "pct": int(toks[-1][:-1])})
    return out


ELK_CONFIG = {
    "name": "Oregon",
    "state": "oregon",
    "species": {"key": "elk", "name": "Elk"},
    "title": "Oregon Elk Planner",
    "unitWord": "Unit", "unitsWord": "units",
    "zoneWord": "zone", "zonesWord": "zones",
    "weapons": [
        {"key": "archery", "label": "Archery", "name": "archery"},
        {"key": "rifle", "label": "Rifle", "name": "rifle"},
    ],
    "firstYear": FIRST_YEAR, "lastYear": LAST_YEAR,
    "tagMode": "none",
    "tags": "General seasons OTC for residents and nonresidents · controlled hunts by draw",
    "pubDefault": 0,
    "defaultSel": "16",
    "intro": ("Oregon's general elk seasons are OTC for residents and nonresidents: archery statewide, and rifle "
              "Coast, Cascade and Rocky Mountain bull seasons by unit. Much of eastern Oregon is controlled hunts only, "
              "so those units show up dotted on the map: switch to Controlled hunts above to see them."),
    "notes": [
        ["Success", "is elk taken ÷ hunters in the unit's general seasons for the weapon picked, summed over the window's years. "
                    "Where a unit has two general seasons (Coast 1st and 2nd, early and late bow), both are added together, so a hunter "
                    "who hunted both counts twice."],
        ["Bulls 6+ pts and Spikes", "are shares of bulls taken, left blank where fewer than 10 bulls were counted in the window."],
        ["Rifle", "is ODFW's \"any legal weapon\" general seasons. Oregon has no general muzzleloader elk season."],
        ["Public land", "is the share of each unit that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer."],
        ["Year-to-year swings are noise, not bad data.", "ODFW's figures are estimates from mandatory hunter reports. Lean on the 5-year window."],
        ["Gaps", "ODFW's harvest summaries on its website go back to 2014; 2015 on are used here (2014 is in a different layout). The 2015–2017 reports give no days hunted, and 2018 gives no antler points, so those years are left out of days per elk and the 6+ and spike shares. Some seasons moved from general to controlled, so a unit can drop out of a weapon partway through."],
    ],
    "sources": "ODFW estimated elk harvest by wildlife management unit and hunt, 2015–2025; ODFW preference point draw reports, 2024–2026; ODFW wildlife management units; Esri USA Federal Lands.",
    "foot": "Check current ODFW regulations before you apply or hunt.",
}
DEER_CONFIG = copy.deepcopy(ELK_CONFIG)
DEER_CONFIG.update({
    "species": {"key": "deer", "name": "Deer", "singular": "deer", "plural": "deer", "male": "buck", "males": "bucks",
                "females": "does", "trophy": "4+", "trophyPts": "4 or more points"},
    "title": "Oregon Deer Planner",
    "defaultSel": "19",
    "intro": ("Oregon's general buck seasons are OTC for residents and nonresidents: western Oregon rifle and archery "
              "by unit. Eastern Oregon buck hunts are controlled hunts by draw, so those units show up dotted on the map: "
              "switch to Controlled hunts above to see them."),
    "notes": [
        ["Success", "is deer taken ÷ hunters in the unit's general seasons for the weapon picked, summed over the window's years. Early and late bow "
                    "seasons are added together, so a hunter who hunted both counts twice."],
        ["Bucks 4+ pts", "is the share of bucks taken with 4 or more points, left blank where fewer than 10 bucks were counted."],
        ["Rifle", "is ODFW's general \"any legal weapon\" western Oregon buck season. Oregon has no general muzzleloader deer season."],
        ["Public land", "is the share of each unit that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer."],
        ["Year-to-year swings are noise, not bad data.", "ODFW's figures are estimates from mandatory hunter reports. Lean on the 5-year window."],
        ["Gaps", "ODFW's harvest summaries on its website go back to 2014; 2015 on are used here (2014 is in a different layout). The 2015–2017 reports give no days hunted, and 2018 gives no antler points, so those years are left out of days per deer and the 4+ share. Eastern Oregon archery deer moved to controlled hunts in 2021, so eastern units drop out of archery."],
        ["Eastern Oregon deer hunt areas", "From 2026, ODFW runs Eastern Oregon controlled buck hunts by new Deer Hunt Areas instead of units, so the controlled hunts and draw odds shown here are the last seasons under the old hunts: use them as history, and check ODFW's 2026 hunt list before you apply."],
    ],
    "sources": "ODFW estimated buck deer harvest by wildlife management unit and hunt, 2015–2025; ODFW preference point draw reports, 2024–2026; ODFW wildlife management units; Esri USA Federal Lands.",
})


def shared():
    feats = cached("or_wmu_map", lambda: arcgis_query(WMU, f="geojson", outSR=4326, maxAllowableOffset=0.003, geometryPrecision=4))
    fine = cached("or_wmu_fine", lambda: arcgis_query(WMU, f="geojson", outSR=4326, maxAllowableOffset=0.0005, geometryPrecision=5))
    fed = cached("or_federal", lambda: federal_lands((-124.8, 41.9, -116.4, 46.4)))
    keep = lambda f: f.get("geometry") and int(f["properties"]["UNIT_NUM"]) >= 10
    names = {str(f["properties"]["UNIT_NUM"]): re.sub(r"\bMc([a-z])", lambda m: "Mc" + m.group(1).upper(), f["properties"]["UNIT_NAME"].title().replace("Mtn", "Mountain")) for f in feats if keep(f)}
    geo = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"unit": str(f["properties"]["UNIT_NUM"])},
                                                      "geometry": d3_geometry(f["geometry"])} for f in feats if keep(f)]}
    fine_feats = [{"type": "Feature", "properties": {"unit": str(f["properties"]["UNIT_NUM"])}, "geometry": f["geometry"]} for f in fine if keep(f)]
    pub = {p["unit"]: p for p in public_shares(fine_feats, fed)}
    return {"geo": geo, "names": names, "pub": pub}


def read_all(sp, names):
    """Every parsed row for a species: {(year, weapon): rows}. Years ODFW hasn't posted (or we can't reach) are skipped."""
    match = reader(names)
    out = {}
    for y in range(FIRST_YEAR, LAST_YEAR + 1):
        for w in ("archery", "muzzleloader", "rifle"):
            try:
                path = fetch_pdf(pdf_url(y, sp, w))
            except Exception as e:
                print(f"  note: Oregon {y} {sp} {w} harvest summary not read: {e}")
                continue
            n, ti, std = schema(y, sp)
            rows = parse(path, n, match, ti)
            for r in rows:
                r["v"] = std(r["v"])
            out[(y, w)] = rows
    return out


def build_species(sp, S, parsed):
    cfg = copy.deepcopy(ELK_CONFIG if sp == "elk" else DEER_CONFIG)
    print("Oregon", sp)
    acc = collections.defaultdict(lambda: {"v": [0] * 11, "days": True, "pts": [0] * 11, "ptsM": 0})
    zone_of = collections.Counter()
    for (y, w), rows in parsed.items():
        for r in rows:
            zone_of[(r["unit"], r["zone"])] += 1
            if r["sec"] != "g":
                continue
            a = acc[(w, r["unit"], y)]
            v = r["v"]
            for i in range(5):
                if v[i] is None:
                    a["days"] = False if i == 1 else a["days"]
                else:
                    a["v"][i] += v[i]
            if v[5] is not None:   # point classes reported: count these males toward the trophy and spike shares
                a["ptsM"] += v[3]
                for i in range(5, len(v)):
                    a["pts"][i] += v[i]
    out = []
    for (w, u, y), a in sorted(acc.items(), key=lambda kv: (kv[0][2], kv[0][0], int(kv[0][1]))):
        v = a["v"]
        hunters, total, males = v[0], v[4], v[3]
        days = v[1] if a["days"] else None
        if hunters <= 0:
            continue
        pm = a["ptsM"]
        spike, top = a["pts"][5], a["pts"][10 if sp == "elk" else 8]
        out.append(harvest_row(w, u, y, total, hunters, males, round(100 * spike / pm, 1) if pm else None,
                               round(100 * top / pm, 1) if pm else None, days))
    years = sorted({r[2] for r in out})
    # Seasons that went from general to controlled (eastern archery deer in 2021, some eastern elk): keep a unit's
    # weapon only if it still had a general season in the last three years, so old seasons don't show as current.
    recent = {(r[0], r[1]) for r in out if r[2] > years[-1] - 3}
    dropped = sorted({(r[0], r[1]) for r in out} - recent)
    if dropped:
        print(f"  note: {len(dropped)} unit-weapon pairs with no general season since {years[-1] - 2} left out")
    out = [r for r in out if (r[0], r[1]) in recent]
    cfg["lastYear"] = years[-1]
    cfg["sources"] = cfg["sources"].replace("2015–2025", f"{years[0]}–{years[-1]}")
    used = {r[0] for r in out}
    cfg["weapons"] = [w for w in cfg["weapons"] if w["key"] in used]
    best_zone = {}
    for (u, z), c in zone_of.items():
        if z and c > best_zone.get(u, ("", 0))[1]:
            best_zone[u] = (z, c)
    units, zones = [], collections.defaultdict(list)
    for f in sorted(S["geo"]["features"], key=lambda f: int(f["properties"]["unit"])):
        u = f["properties"]["unit"]
        z = best_zone.get(u, ("", 0))[0]
        p = S["pub"].get(u, {})
        units.append({"unit": u, "name": S["names"].get(u, ""), "zone": z, "publicShare": p.get("publicShare"), "areaKm2": p.get("areaKm2")})
        if z:
            zones[z].append(u)
    zl = [{"zone": z, "num": i + 1, "units": us} for i, (z, us) in enumerate(sorted(zones.items()))]
    return write_state("or-" + sp, cfg, out, units, zl, S["geo"])


def build():
    S = shared()
    for sp in ("elk", "deer"):
        parsed = read_all(sp, S["names"])
        build_species(sp, S, parsed)
        cached_controlled(sp, parsed)


def cached_controlled(sp, parsed):
    """Keep the parsed controlled-hunt rows for regs.py (seasons and draw hunts)."""
    import json
    rows = [{"year": y, "w": w, **r} for (y, w), rs in parsed.items() for r in rs]
    with open(os.path.join(CACHE, f"or_{sp}_hunts.json"), "w") as f:
        json.dump(rows, f)


if __name__ == "__main__":
    build()
