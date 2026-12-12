"""Idaho: IDFG general-season elk harvest 2006–2025, 2026 nonresident draw odds,
2027 nonresident tag numbers, GMU boundaries and public land share.

This first version builds from pipeline/seed/idaho_seed.json, the dataset behind the
original Idaho elk planner (compiled December 2026 from IDFG's Hunt Planner, the 2027
Nonresident Supplement and the 2026 nonresident draw results). To refresh it for a new
season, update the seed, or replace load_seed() with a live download from IDFG.
"""
import json
import os

from common import ROOT, d3_geometry, harvest_row, write_state

SEED = os.path.join(ROOT, "pipeline", "seed", "idaho_seed.json")
METHODS = {"archery": "archery", "muzzleloader": "muzzleloader", "any weapon": "rifle"}

CONFIG = {
    "name": "Idaho",
    "state": "idaho",
    "species": {"key": "elk", "name": "Elk"},
    "title": "Idaho elk planner",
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


def build():
    print("Idaho")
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
    return write_state("id-elk", CONFIG, rows, units, zones, {"type": "FeatureCollection", "features": feats})


if __name__ == "__main__":
    build()
