"""Idaho: IDFG general-season elk harvest 2006–2025, 2026 nonresident draw odds,
2027 nonresident tag numbers, GMU boundaries and public land share.

This first version builds from pipeline/seed/idaho_seed.json, the dataset behind the
original Idaho elk planner (compiled December 2026 from IDFG's Hunt Planner, the 2027
Nonresident Supplement and the 2026 nonresident draw results). To refresh it for a new
season, update the seed, or replace load_seed() with a live download from IDFG.
"""
import json
import os

import copy

from common import ROOT, cached, d3_geometry, get_text, harvest_row, html_table, write_state
import migration

SEED = os.path.join(ROOT, "pipeline", "seed", "idaho_seed.json")
METHODS = {"archery": "archery", "muzzleloader": "muzzleloader", "any weapon": "rifle"}

CONFIG = {
    "name": "Idaho",
    "state": "idaho",
    "species": {"key": "elk", "name": "Elk"},
    "title": "Idaho Elk Planner",
    "unitWord": "Unit", "unitsWord": "units",
    "zoneWord": "zone", "zonesWord": "zones",
    "weapons": [
        {"key": "archery", "label": "Archery", "name": "archery"},
        {"key": "muzzleloader", "label": "Muzzleloader", "name": "muzzleloader"},
        {"key": "rifle", "label": "Rifle (any weapon)", "name": "rifle"},
    ],
    "firstYear": 2006, "lastYear": 2025,
    "tagMode": "draw",
    "tagLabel": "Draw odds for",
    "tagOptions": ["A", "B"],
    "drawYear": 2026, "tagYear": 2027,
    "pubDefault": 50,
    "defaultSel": "12",
    "residency": True,
    "residentIntro": ("Residents buy A or B zone tags over the counter, so there's no draw. Capped zones have a set number of "
                      "resident tags that go on sale on one day in early July and can sell out. Pick A or B to match the tag "
                      "whose season covers your weapon."),
    "intro": ("Which tag covers your weapon's season varies by zone, so check the zone's seasons and pick A or B "
              "to match. In most zones the general muzzleloader seasons are cow hunts, so muzzleloader bull "
              "figures are thin."),
    "zoneCaption": ("You apply by zone. Success and bull figures here pool every unit in the zone for the "
                    "weapon and window picked."),
    "notes": [
        ["Success", "is elk taken ÷ hunters for the weapon picked, summed over the window's years, so a big year with few hunters doesn't skew it. It counts cows where a season allowed them."],
        ["Rifle (any weapon)", "is IDFG's \"any weapon\" general season, which takes rifles, muzzleloaders and bows. Muzzleloader and Archery are those weapon-only seasons."],
        ["Bulls 6+ pts and Spikes", "are shares of bulls taken, weighted by the bulls taken each year, and are left blank where fewer than 10 bulls were counted in the window. Spike-only seasons, such as some in Island Park, show up as 100% spikes."],
        ["Draw odds", "come from Idaho's first nonresident draw (2026 season, first application period): tags ÷ first-choice applicants in the zone, capped at 100%. They apply to the whole zone, and only one year of draws exists so far. Pick A or B to match the tag whose season covers your weapon."],
        ["Draw × success", "multiplies the two: a rough chance of drawing the tag and then taking an elk."],
        ["6+ bulls per hunter", "is bulls with 6 or more points taken for every hunter. It counts bulls only, so cows taken in either-sex or antlerless seasons don't raise it."],
        ["Public land", "is the share of each unit that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer laid over IDFG's unit boundaries. State endowment land counts as non-public here, and some public parcels may have no legal access."],
        ["Cows in harvest", "is the share of all elk taken that were antlerless, flagged at 10% or more."],
        ["Gaps", "Some unit boundaries changed in 2022, so older years may not match today's units exactly. Unit 74's 2022 archery figure wasn't captured. Hells Canyon and Owyhee have no general archery season. IDFG's tables before 2016 leave some cells blank."],
    ],
    "sources": "IDFG Hunt Planner general-season elk harvest statistics, 2006–2025; IDFG 2027 Nonresident Supplement (units, caps, tag limits); IDFG 2026 nonresident draw data; Esri USA Federal Lands.",
    "foot": "Check current IDFG regulations before you apply or hunt.",
}


def load_seed():
    with open(SEED) as f:
        return json.load(f)


DEER_CONFIG = {
    "name": "Idaho",
    "state": "idaho",
    "species": {"key": "deer", "name": "Deer", "singular": "deer", "plural": "deer", "male": "buck", "males": "bucks",
                "females": "does", "trophy": "4+/5+", "trophyM": "Trophy bucks", "trophyPts": "4+ points (mule deer) or 5+ points (whitetail)"},
    "title": "Idaho Deer Planner",
    "unitWord": "Unit", "unitsWord": "units",
    "zoneWord": "zone", "zonesWord": "zones",
    "weapons": [
        {"key": "rifle", "label": "Rifle (any weapon)", "name": "rifle"},
        {"key": "archery", "label": "Archery", "name": "archery"},
        {"key": "muzzleloader", "label": "Muzzleloader", "name": "muzzleloader"},
    ],
    "firstYear": 2006, "lastYear": 2025,
    "tagMode": "none",
    "pubDefault": 50,
    "defaultSel": "39",
    "extraCols": [{"f": "whitetail", "t": "Whitetail share", "src": "whitetailPct"}],
    "intro": ("Idaho reports mule deer and whitetail together, with each unit's whitetail share. Residents buy general "
              "deer tags over the counter; nonresidents draw for them by unit, and those draw odds aren't shown here yet. "
              "Check the seasons for your unit: some are whitetail-only or have antler-point rules."),
    "notes": [
        ["Success", "is deer taken ÷ hunters for the weapon picked, summed over the window's years. It counts does where a season allowed them."],
        ["Rifle (any weapon)", "is IDFG's \"any weapon\" general season, which takes rifles, muzzleloaders and bows."],
        ["Whitetail share", "is the share of deer taken that were white-tailed deer. The rest are mule deer."],
        ["Trophy bucks", "follow IDFG's own measures: mule deer bucks with 4 or more points and whitetail bucks with 5 or more points. IDFG reports each as a share of that species' bucks, so trophy bucks here are worked out from those shares and the whitetail share. IDFG has measured it this way since 2016, so earlier years are left out of the trophy figures."],
        ["Bucks per hunter", "is antlered deer taken ÷ hunters. Trophy bucks per hunter counts only trophy bucks."],
        ["Public land", "is the share of each unit that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer. State endowment land counts as non-public here."],
        ["Does in harvest", "is the share of all deer taken that were antlerless, flagged at 10% or more."],
        ["Mule deer migration", "is the share of each unit covered by mule deer migration corridors that IDFG mapped from GPS-collared deer with the USGS Corridor Mapping Team. Corridors are graded by how many of a herd's collared deer used them, from a single deer to more than 20% of the herd; the map shades them blue, darker where more deer travel, with stopovers outlined in dots. Herds were collared mostly in southern and eastern Idaho, so 0% in the north means not mapped, not no migration. These are mule deer only; whitetails weren't mapped."],
        ["Year-to-year swings are noise, not bad data.", "Unit figures come from hunter reports. Lean on the 5- and 10-year windows."],
    ],
    "sources": "IDFG Hunt Planner general-season deer harvest statistics, 2006–2025; IDFG game management units; Esri USA Federal Lands; IDFG mule deer migration corridors (USGS Corridor Mapping Team, Ungulate Migrations of the Western United States).",
    "foot": "Check current IDFG regulations before you apply or hunt.",
}
DEER_METHODS = {"Archery": "archery", "Muzzleloader": "muzzleloader", "Any Weapon": "rifle"}


def num(v):
    v = str(v).replace(",", "").strip()
    try:
        return float(v)
    except ValueError:
        return None


def build_deer(seed):
    print("Idaho deer")
    rows = []
    for y in range(DEER_CONFIG["firstYear"], DEER_CONFIG["lastYear"] + 1):
        t = cached(f"id_deer_{y}", lambda y=y: dict(zip(("head", "rows"), html_table(
            get_text(f"https://idfg.idaho.gov/ifwis/huntplanner/stats/?season=general&game=deer&yr={y}"), "stattable"))))
        h = t["head"]
        for r in t["rows"]:
            r = dict(zip(h, r))
            m = DEER_METHODS.get(r.get("Take Method"))
            H, N = num(r.get("Harvest")), num(r.get("Hunters"))
            if not m or H is None or N is None:
                continue
            a = num(r.get("Antlered"))
            if a is None:
                a = H - (num(r.get("Antlerless")) or 0)
            wt, p4, p5 = num(r.get("%Whitetail")), num(r.get("%4+Pts")), num(r.get("%5+Pts"))
            trophy = None
            if y >= 2016 and a and wt is not None:
                w = wt / 100
                if w >= 0.999 and p5 is not None:
                    trophy = p5
                elif w <= 0.001 and p4 is not None:
                    trophy = p4
                elif p4 is not None and p5 is not None:
                    trophy = round((1 - w) * p4 + w * p5, 1)
            row = harvest_row(m, r["Unit"], y, H, N, int(a), None, trophy, num(r.get("Days")))
            row.append(wt)
            rows.append(row)
    rows.sort(key=lambda r: (r[2], r[0], r[1]))
    units = [{k: v for k, v in u.items() if k != "zone"} | {"zone": ""} for u in seed["units"]]
    mig_units, mig = migration.layer(
        migration.idaho_mule_deer(), seed["geo"]["features"], "mule deer",
        "Idaho Department of Fish and Game mule deer migration corridors (mapped with the USGS Corridor Mapping Team)",
        "Corridors were mapped from GPS-collared mule deer in about two dozen herds, mostly in southern and eastern Idaho. "
        "Units with no collaring study show 0%, which means not mapped, not that deer don't migrate there.")
    for u in units:
        u.update(mig_units.get(u["unit"], {}))
    return write_state("id-deer", DEER_CONFIG, rows, units, [], seed["geo"], extra_cols=["whitetailPct"], migration=mig)


def build():
    seed = build_elk()
    build_deer(seed)


def build_elk():
    print("Idaho elk")
    d = load_seed()
    cols = d["h"]["cols"]
    rows = []
    for a in d["h"]["rows"]:
        r = dict(zip(cols, a))
        if r["hunters"] is None or r["harvest"] is None:
            continue
        rows.append(harvest_row(METHODS[r["method"]], r["unit"], r["year"], r["harvest"], r["hunters"],
                                r["antlered"], r["spikePct"], r["sixPct"]))

    zone_of = {}
    zones = []
    for z in d["z"]:
        us = [u.strip() for u in str(z["units"]).split(",")]
        for u in us:
            zone_of[u] = z["zone"]
        zones.append({"zone": z["zone"], "units": us, "capped": z["capped"], "nrTags": z["nrA"],
                      "draw": {"A": z["drawA"], "B": z["drawB"]}})

    pub = {str(p["unit"]): p for p in d["p"]}
    unit_ids = sorted(set(pub) | {f["properties"]["unit"] for f in d["g"]["features"]},
                      key=lambda s: (int("".join(c for c in s if c.isdigit())), s))
    units = [{"unit": u, "name": "", "zone": zone_of.get(u, ""),
              "publicShare": pub[u]["publicShare"] if u in pub else None,
              "areaKm2": pub[u]["areaKm2"] if u in pub else None} for u in unit_ids]

    feats = [{"type": "Feature", "properties": {"unit": f["properties"]["unit"]},
              "geometry": d3_geometry(f["geometry"], nd=4)} for f in d["g"]["features"]]
    geo = {"type": "FeatureCollection", "features": feats}
    write_state("id-elk", CONFIG, rows, units, zones, geo)
    return {"units": units, "geo": geo}


if __name__ == "__main__":
    build()
