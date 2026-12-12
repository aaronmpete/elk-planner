"""Washington: WDFW general-season elk harvest, 2026 regulations and GMU boundaries,
all from WDFW's public ArcGIS server (geodataservices.wdfw.wa.gov).

WDFW's website (wdfw.wa.gov) blocks scripted downloads, but its Hunt Planner GIS
service serves the same numbers as the published harvest reports.
"""
import collections

from shapely import make_valid
from shapely.geometry import shape

from common import (arcgis_query, cached, d3_geometry, federal_lands, harvest_row,
                    outline, public_shares, write_state)

GIS = "https://geodataservices.wdfw.wa.gov/arcgis/rest/services"
HARVEST = GIS + "/WP_HuntPlanner/Harvest/MapServer/1/query"
REGS = GIS + "/WP_HuntPlanner/Regulation/MapServer/1/query"
GMUS = GIS + "/MapServices/LocatorsWM/MapServer/5/query"
DISTRICTS = GIS + "/MapServices/HOReferenceService/MapServer/1/query"
COUNTIES = GIS + "/MapServices/HOReferenceService/MapServer/3/query"

FIRST_YEAR = 2006
LAST_YEAR = 2025          # last season with harvest data
REG_YEAR = 2026           # season whose legal-elk rules are shown
METHODS = {"Archery": "archery", "Muzzleloader": "muzzleloader", "Modern Firearm": "modern"}
REG_METHODS = {"Archery": "archery", "Muzzleloader": "muzzleloader", "Firearm": "modern"}

CONFIG = {
    "name": "Washington",
    "title": "Washington elk planner",
    "unitWord": "GMU", "unitsWord": "GMUs",
    "zoneWord": "district", "zonesWord": "districts",
    "weapons": [
        {"key": "archery", "label": "Archery", "name": "archery"},
        {"key": "muzzleloader", "label": "Muzzleloader", "name": "muzzleloader"},
        {"key": "modern", "label": "Modern firearm", "name": "modern firearm"},
    ],
    "firstYear": FIRST_YEAR, "lastYear": LAST_YEAR, "regYear": REG_YEAR,
    "tagMode": "area",
    "tagLabel": "Elk tag area",
    "tagOptions": ["Eastside", "Westside"],
    "pubDefault": 25,
    "defaultSel": "121",
    "intro": ("Washington's general elk tags are sold over the counter, so there's no draw. You pick one tag: "
              "Eastside or Westside, and archery, muzzleloader or modern firearm. That tag covers every general "
              "season for that weapon on its side of the state. Check the legal elk column: many GMUs are "
              "3-point minimum or spike-only, which shapes both success and the bull figures."),
    "zoneCaption": ("WDFW reports harvest by wildlife district. Figures here pool every GMU in the district "
                    "for the weapon and window picked."),
    "notes": [
        ["Success", "is elk taken ÷ hunters for the weapon picked, summed over the window's years, so a big year with few hunters doesn't skew it. It counts cows where a season allowed them."],
        ["Weapons", "are WDFW's general-season weapon types. Hunters with a multiple-weapon tag are left out."],
        ["Bulls per hunter", "is antlered elk taken ÷ hunters. 6+ bulls per hunter counts only bulls with 6 or more points on one side. Both leave out cows."],
        ["Bulls 6+ pts and Spikes", "are shares of antlered elk taken, weighted by the bulls taken each year, and are left blank where fewer than 10 bulls were counted in the window. Spike-only GMUs, such as the Blue Mountains (145–186) and the Yakima and Colockum units (328–371), show up as mostly or all spikes."],
        ["Legal elk (2026)", "is the general-season rule for the whole GMU and weapon. \"Early\" and \"Late\" mark seasons with different rules. \"Not set GMU-wide\" means the season there is set by elk area, or there isn't one. Some GMUs have elk-area exceptions and master-hunter-only seasons, so read the pamphlet."],
        ["Year-to-year swings are noise, not bad data.", "WDFW's GMU figures match its published harvest reports, but they are estimates expanded from hunter reports, and a GMU that takes 5 bulls in a year can swing wildly. Lean on the 5- and 10-year windows."],
        ["Statewide success", "uses WDFW's statewide totals, which count each hunter once. Adding up GMUs counts a hunter once in every GMU they hunted, so GMU figures run a little lower."],
        ["Days per elk", "is hunter days ÷ elk taken. Lower is better."],
        ["Public land", "is the share of each GMU that is Forest Service, BLM, Bureau of Reclamation or Fish and Wildlife Service land, from Esri's USA Federal Lands layer. National parks are left out. State DNR and WDFW land isn't in that layer, which undercounts some eastside GMUs, and some public parcels may have no legal access."],
        ["Cows in harvest", "is the share of all elk taken that were antlerless, flagged at 10% or more."],
        ["Gaps", "WDFW's GMU tables have no hunter counts for 2008 and no point breakdown before 2008. GMU boundaries have shifted at times, so older years may not match today's GMUs exactly."],
    ],
    "sources": "WDFW Hunt Planner general-season elk harvest data, 2006–2025; WDFW 2026 general elk seasons; WDFW GMU, district and county boundaries; Esri USA Federal Lands.",
    "foot": "Check current WDFW regulations before you buy a tag or hunt.",
}


def build():
    print("Washington")
    gen = cached("wa_harvest", lambda: arcgis_query(
        HARVEST, where="Animal='Elk' AND Opportunity='General Season' AND UnitType IN ('GMU','Statewide')",
        order_by="ID"))
    reg = cached("wa_regs", lambda: arcgis_query(
        REGS, where=f"AnimalCategory='Elk' AND LicenseYear={REG_YEAR} AND Opportunity='General Season'",
        order_by="RegulationUnitID", page=1000))
    gmu_map = cached("wa_gmu_map", lambda: arcgis_query(
        GMUS, where="GMU_Num>=100", out_fields="GMU_Num,GMU_Name,EastWest_Ind", f="geojson",
        outSR=4326, maxAllowableOffset=0.004, geometryPrecision=4))
    gmu_fine = cached("wa_gmu_fine", lambda: arcgis_query(
        GMUS, where="GMU_Num>=100", out_fields="GMU_Num", f="geojson",
        outSR=4326, maxAllowableOffset=0.0005, geometryPrecision=5))
    districts = cached("wa_districts", lambda: arcgis_query(
        DISTRICTS, f="geojson", outSR=4326, maxAllowableOffset=0.001))
    counties = cached("wa_counties", lambda: arcgis_query(
        COUNTIES, f="geojson", outSR=4326, maxAllowableOffset=0.001))
    fed = cached("wa_federal", lambda: federal_lands((-124.9, 45.5, -116.9, 49.1)))

    # Districts named by the counties they mostly cover; each GMU goes to the district it overlaps most.
    D = [(f["properties"]["WPD_Num"], make_valid(shape(f["geometry"]))) for f in districts
         if f["properties"]["WPD_Num"] < 100]
    C = [(f["properties"]["CNTY"], make_valid(shape(f["geometry"]))) for f in counties]
    dname = {}
    for n, dg in D:
        cs = sorted([(c, cg.intersection(dg).area / cg.area) for c, cg in C], key=lambda x: -x[1])
        dname[n] = "D%d %s" % (n, "–".join(c for c, s in cs if s > 0.3))
    gmu_district = {}
    for f in gmu_fine:
        g = make_valid(shape(f["geometry"]))
        u = str(f["properties"]["GMU_Num"])
        best = max(D, key=lambda d: d[1].intersection(g).area)
        if best[1].intersection(g).area <= 0:
            best = min(D, key=lambda d: d[1].distance(g.centroid))
        gmu_district[u] = best[0]

    side = {str(f["properties"]["GMU_Num"]): "Eastside" if f["properties"]["EastWest_Ind"] == 1 else "Westside"
            for f in gmu_map}
    names = {str(f["properties"]["GMU_Num"]): f["properties"]["GMU_Name"] for f in gmu_map}

    rows, statewide = [], []
    for x in gen:
        y = x["LicenseYear"]
        if x["Method"] not in METHODS or y < FIRST_YEAR or y > LAST_YEAR:
            continue
        m = METHODS[x["Method"]]
        if x["UnitType"] == "Statewide":
            if x["Hunters"]:
                statewide.append({"method": m, "year": y, "harvest": x["HarvestTotal"], "hunters": x["Hunters"]})
            continue
        u = str(x["UnitNumber"])
        if x.get("UnitName") and x["UnitName"].lower() != "n/a":
            names.setdefault(u, x["UnitName"])
        if x["Hunters"] is None or x["HarvestTotal"] is None:
            continue  # 2008 has no hunter counts
        a = x["HarvestAntlered"]
        spike = six = None
        if a and x["HarvestPoint1"] is not None:
            spike = round(100 * x["HarvestPoint1"] / a, 1)
        if a and x["HarvestPoint6"] is not None:
            six = round(100 * x["HarvestPoint6"] / a, 1)
        rows.append(harvest_row(m, u, y, x["HarvestTotal"], x["Hunters"], a, spike, six, x["HunterDays"]))
    rows.sort(key=lambda r: (r[2], r[0], int(r[1])))

    # Legal elk per GMU and weapon for REG_YEAR, early season first.
    seasons = collections.defaultdict(list)
    for x in reg:
        if x["UnitType"] != "GMU":
            continue
        sd, m = x["Method"].split(" ", 1)
        seasons[(str(x["Unit"]), REG_METHODS[m])].append(
            (x["StartDate"], x["LegalHarvest"], x["HunterRestriction"] == "Open to all hunters", sd))
    legal = collections.defaultdict(dict)
    tag_of = {}
    for (u, m), v in seasons.items():
        v.sort()
        open_ = [s for s in v if s[2]]
        if open_:
            if len({s[1] for s in open_}) > 1:
                parts = [open_[0]] + [s for i, s in enumerate(open_[1:], 1) if s[1] != open_[i - 1][1]]
                txt = " · ".join(("Early: " if i == 0 else "Late: ") + s[1] for i, s in enumerate(parts))
            else:
                txt = open_[0][1]
        else:
            txt = "Master hunters only"
        legal[u][m] = txt
        tag_of[u] = "Eastside" if v[0][3] == "Eastern" else "Westside"

    pub = {p["unit"]: p for p in public_shares(gmu_fine, fed, key="GMU_Num")}
    units = []
    for u in sorted(side, key=int):
        units.append({"unit": u, "name": names.get(u, ""), "zone": dname[gmu_district[u]],
                      "area": tag_of.get(u, side[u]),
                      "publicShare": pub[u]["publicShare"], "areaKm2": pub[u]["areaKm2"],
                      "legal": {m: legal[u].get(m, "Not set GMU-wide (see elk areas)") for m in METHODS.values()}})

    by_zone = collections.defaultdict(list)
    for u in units:
        by_zone[u["zone"]].append(u)
    zones = []
    for n, _ in sorted(D):
        z = dname[n]
        us = by_zone[z]
        zones.append({"zone": z, "num": n, "units": [u["unit"] for u in us],
                      "area": collections.Counter(u["area"] for u in us).most_common(1)[0][0]})

    feats = [{"type": "Feature", "properties": {"unit": str(f["properties"]["GMU_Num"])},
              "geometry": d3_geometry(f["geometry"])} for f in gmu_map]
    split = outline(gmu_map, lambda f: f["properties"]["EastWest_Ind"] == 1)
    return write_state("wa", CONFIG, rows, units, zones, {"type": "FeatureCollection", "features": feats},
                       statewide=sorted(statewide, key=lambda s: (s["method"], s["year"])), split=split)


if __name__ == "__main__":
    build()
