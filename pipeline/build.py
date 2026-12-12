"""Build the data files and pages for every state, or the ones named:

    python pipeline/build.py          # all states
    python pipeline/build.py wa id    # just these

Each state module writes site/data/<state>-<species>.json. Afterwards this script writes
data/states.json for the home page and one small page per state and species
(site/<state name>/<species>/index.html).
"""
import importlib
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "states"))

STATES = ["id", "wa"]

if __name__ == "__main__":
    for code in sys.argv[1:] or STATES:
        importlib.import_module(code).build()
    import pages
    import summary
    summary.build()
    pages.build()
