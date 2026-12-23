"""Build the data files and pages for every state, or the ones named:

    python pipeline/build.py          # all states
    python pipeline/build.py wa id    # just these

Each state module writes site/data/<state>-<species>.json. Afterwards this script lays the USGS
ungulate migration maps over each planner's units (pipeline/migration.py), adds each unit's seasons and draw hunts (pipeline/regs.py), then writes
data/states.json for the home page and one small page per state and species
(site/<state name>/<species>/index.html).
"""
import importlib
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "states"))

STATES = ["id", "mt", "or", "wa", "wy"]

if __name__ == "__main__":
    codes = sys.argv[1:] or STATES
    for code in codes:
        importlib.import_module(code).build()
    import land
    land.build(codes)   # state land and Access Yes!; keeps the last files if a source is down
    import records
    records.build(codes)   # record-book counties (hand-kept table in records.py)
    import migration
    try:
        migration.build(codes)
    except Exception as e:  # ScienceBase down: keep the migration files from the last build
        print("  WARNING: migration maps not rebuilt, keeping the existing files:", e)
    import fire
    try:
        fire.build(codes)   # wildfire history by unit (NIFC)
    except Exception as e:  # NIFC down: keep the fire files from the last build
        print("  WARNING: wildfire history not rebuilt, keeping the existing files:", e)
    import regs
    regs.build(codes)   # keeps the last files for a state whose agency can't be reached
    import water
    water.build(codes)   # springs (USGS NHD) and named wallows (USGS GNIS) by unit; keeps the last files if USGS is down
    import ranges
    ranges.build(codes)   # agency seasonal ranges (fall, winter, crucial winter, yearlong); keeps the last files if a source is down
    import snow
    try:
        snow.build(codes)   # snow on the ground (SNODAS); only rebuilt with SNOW=1, since it downloads ~1,400 daily grids
    except Exception as e:  # NSIDC down: keep the snow files from the last build
        print("  WARNING: snow not rebuilt, keeping the existing files:", e)
    import wilderness
    try:
        wilderness.build()   # designated wilderness share (Forest Service)
    except Exception as e:
        print("  WARNING: wilderness not rebuilt, keeping the existing file:", e)
    import finder
    finder.build()   # the 1-10 rated hunt list behind the home page and the short versions
    import pages
    import summary
    summary.build()
    pages.build()
    import seo
    seo.build()   # one page per unit, canonical/social tags, sitemap.xml and robots.txt
