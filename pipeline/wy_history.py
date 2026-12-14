"""Build pipeline/seed/wy_history.json from WGFD's older harvest reports.

WGFD keeps only its last few harvest reports online (wgfd.wyo.gov/hunting-trapping/harvest-reports-surveys). The older
ones used to live at wgfd.wyo.gov/WGFD/media/content/PDF/Hunting/Harvest Reports/ and are saved in the Internet
Archive. Download them into a folder (keeping WGFD's file names), then run:

    python pipeline/wy_history.py <folder>

  HR<year>_FullReport.pdf   2007-2014: every species in one "Annual Report of Big and Trophy Game Harvest"
  HR<year>_Elk.pdf, HR<year>_Deer.pdf   2015-2019
  2020-Elk-*.pdf, 2020-Deer-*.pdf       2020 (the 2020 elk report is also still on WGFD's site)

Wayback addresses: https://web.archive.org/web/<timestamp>id_/<original url>; list the saved copies with
https://web.archive.org/cdx/search/cdx?url=wgfd.wyo.gov/WGFD/media/content/PDF/Hunting/Harvest*&fl=timestamp,original

Drawing odds (2010-2018) sit beside them in the same Wayback folder, .../PDF/Hunting/Drawing Odds/:
  DRAW_<ELK|DEER>_PP_NONRES_<year>.pdf, _PP_NONRESSP_, _RD_NONRES_, _RD_NONRESSP_   nonresident regular/special draws
  DRAW_<ELK|DEER>_RES_<year>.pdf (DRAW_..._RD_RES_ to 2012)                          resident draw
  DRAW_<ELKCC|DEERDF>_NONRES_<year>.pdf, _RES_                                       cow/calf and doe/fawn draws
(2014's deer reports are also saved as 2014-DRAW_DEER_....pdf). A year is kept only when its resident and nonresident
reports are all there, so its overall odds are complete.

The seed holds each year's parsed hunt-area rows and statewide totals ("elk", "deer"), and each year's first-choice
applicants and draws per license ("draws"); states/wy.py and regs.py read it for every year the current site doesn't cover.
"""
import glob
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "states"))
import wy  # noqa: E402
import regs  # noqa: E402

OUT = os.path.join(HERE, "seed", "wy_history.json")


def files(folder):
    """{species: {year: (path, full report?)}}"""
    out = {"elk": {}, "deer": {}}
    for p in sorted(glob.glob(os.path.join(folder, "*.pdf"))):
        f = os.path.basename(p)
        m = re.match(r"HR(\d{4})_FullReport\.pdf$", f)
        if m:
            for sp in out:
                out[sp].setdefault(int(m.group(1)), (p, True))
            continue
        m = re.match(r"(?:HR)?(\d{4})[_-](Elk|Deer)\b", f, re.I)
        if m:
            out[m.group(2).lower()][int(m.group(1))] = (p, False)   # a species report beats the full one
    return out


def draw_file(folder, year, sp, kind):
    tag = {"elk": ("ELK", "ELKCC"), "deer": ("DEER", "DEERDF")}[sp]
    names = {"pp": [f"{tag[0]}_PP_NONRES"], "spp": [f"{tag[0]}_PP_NONRESSP"], "rnd": [f"{tag[0]}_RD_NONRES"],
             "srnd": [f"{tag[0]}_RD_NONRESSP"], "res": [f"{tag[0]}_RES", f"{tag[0]}_RD_RES"],
             "cc": [f"{tag[1]}_NONRES"], "rescc": [f"{tag[1]}_RES"]}[kind]
    have = {os.path.basename(p).upper(): p for p in glob.glob(os.path.join(folder, "*.pdf"))}
    for n in names:
        for f in (f"DRAW_{n}_{year}.PDF", f"{year}-DRAW_{n}.PDF"):
            if f in have:
                return have[f]
    return None


def draws(folder, seed):
    for sp in ("elk", "deer"):
        for year in range(2005, min(regs.WY_DRAW)):
            paths = {k: draw_file(folder, year, sp, k) for k in ("pp", "spp", "rnd", "srnd", "res", "cc", "rescc")}
            if not all(paths[k] for k in ("pp", "rnd", "res")):
                continue
            missing = [k for k, p in paths.items() if not p]
            rep = regs.wy_year(year, sp, lambda k: wy.pdf_lines(paths[k]) if paths[k] else [])
            out = {}
            cc_missing = not paths["cc"] or not paths["rescc"]
            for code, x in rep.items():
                if cc_missing and not code.startswith("Gen-") and code.split("-")[1] in ("6", "7", "8"):
                    continue   # reduced-price cow/calf, doe/fawn: half the draw isn't there
                res, nr = x.get("res", (0, 0)), x.get("nr", (0, 0))
                if res[0] + nr[0]:
                    out[code] = {"a": res[0] + nr[0], "d": res[1] + nr[1], "ra": res[0], "rd": res[1], "na": nr[0], "nd": nr[1]}
            seed.setdefault("draws", {}).setdefault(sp, {})[str(year)] = out
            print(f"  {sp} {year} draw: {len(out)} licenses" + (f" (no {', '.join(missing)} report)" if missing else ""))


def main(folder):
    seed = {}
    if os.path.exists(OUT):
        with open(OUT) as f:
            seed = json.load(f)
    for sp, years in files(folder).items():
        for year, (path, full) in sorted(years.items()):
            if year in wy.REPORTS[sp] or (os.environ.get("SKIP_DONE") and str(year) in seed.get(sp, {})):
                continue
            recs = wy.parse(path, sp, full)
            st = wy.statewide(path, sp, full)
            main_tab = "elk" if sp == "elk" else "md"
            n = sum(1 for r in recs if r["tab"] == main_tab and r["kind"] == "all")
            if n < 50 or len(st) < 2:
                print(f"  {sp} {year}: only {n} areas / statewide {sorted(st)} read from {os.path.basename(path)}, skipped")
                continue
            seed.setdefault(sp, {})[str(year)] = {"source": os.path.basename(path),
                                                  "recs": [[r[k] for k in wy.HIST_KEYS] for r in recs],
                                                  "statewide": {k: list(v) for k, v in st.items()}}
            print(f"  {sp} {year}: {n} areas, statewide {st}")
    draws(folder, seed)
    for sp in ("elk", "deer"):
        seed[sp] = dict(sorted(seed.get(sp, {}).items()))
    for sp in seed.get("draws", {}):
        seed["draws"][sp] = dict(sorted(seed["draws"][sp].items()))
    with open(OUT, "w") as f:
        json.dump(seed, f, separators=(",", ":"))
    print(f"wrote {os.path.relpath(OUT)}: " + ", ".join(f"{sp} {min(v)}–{max(v)} ({len(v)} years)" for sp, v in seed.items() if sp != "draws" and v))


if __name__ == "__main__":
    main(sys.argv[1])
