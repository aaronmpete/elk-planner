"""Waterfowl harvest by county for the Flyway Forecast: duck, late goose and September Canada goose.

Source: WDFW small game harvest reports, one page per season (2013 on):
  https://wdfw.wa.gov/hunting/management/game-harvest/<year>/small-game
Each page has county tables with Harvest, Hunters and Days.

Writes site/data/flyway-harvest.json: {"counties": {"Grant": {"duck": {"2024": [harvest, hunters, days]}, ...}}}.
Run: python pipeline/flyway_harvest.py [first_year]
"""
import json
import os
import re
import sys
import time
import urllib.request
from datetime import date
from html.parser import HTMLParser

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import SITE_DATA  # noqa: E402

URL = "https://wdfw.wa.gov/hunting/management/game-harvest/{y}/small-game"


class Tables(HTMLParser):
    """Collects every table with the nearest heading text before it."""

    def __init__(self):
        super().__init__()
        self.tables, self.heading, self._h, self._in_h = [], "", [], False
        self._t = None
        self._row = None
        self._cell = None

    def handle_starttag(self, tag, attrs):
        if tag in ("h1", "h2", "h3", "h4", "h5", "caption", "strong") and self._t is None:
            self._in_h, self._h = True, []
        elif tag == "table":
            self._t = {"heading": self.heading, "rows": []}
        elif tag == "tr" and self._t is not None:
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._cell = []

    def handle_endtag(self, tag):
        if tag in ("h1", "h2", "h3", "h4", "h5", "caption", "strong") and self._in_h:
            self._in_h = False
            t = " ".join("".join(self._h).split())
            if t:
                self.heading = t
        elif tag in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append(" ".join("".join(self._cell).split()))
            self._cell = None
        elif tag == "tr" and self._row is not None and self._t is not None:
            if self._row:
                self._t["rows"].append(self._row)
            self._row = None
        elif tag == "table" and self._t is not None:
            self.tables.append(self._t)
            self._t = None

    def handle_data(self, data):
        if self._in_h:
            self._h.append(data)
        if self._cell is not None:
            self._cell.append(data)


def kind(heading):
    h = heading.lower()
    if "duck" in h:
        return "duck"
    if "september" in h and "goose" in h:
        return "sept_goose"
    if "goose" in h:
        return "goose"
    return None


def num(s):
    s = re.sub(r"[^\d.]", "", s or "")
    return int(float(s)) if s else None


def fetch(url):
    for i in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "elk-planner data build"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read().decode("utf-8", "replace")
        except Exception:
            if i == 3:
                raise
            time.sleep(3 * (i + 1))


def main():
    first = int(sys.argv[1]) if len(sys.argv) > 1 else 2013
    out = {"source": "WDFW small game harvest reports", "url": URL.format(y="YEAR"), "years": [], "counties": {}}
    for y in range(first, date.today().year + 1):
        try:
            html = fetch(URL.format(y=y))
        except Exception as e:
            print(f"{y}: not available ({e})")
            continue
        p = Tables()
        p.feed(html)
        got = 0
        for t in p.tables:
            k = kind(t["heading"])
            if not k or not t["rows"]:
                continue
            head = [c.lower() for c in t["rows"][0]]
            if "county" not in head[0] or not any("harvest" in c for c in head):
                continue
            ih = next(i for i, c in enumerate(head) if "harvest" in c)
            iu = next((i for i, c in enumerate(head) if "hunter" in c), None)
            idd = next((i for i, c in enumerate(head) if "day" in c), None)
            for r in t["rows"][1:]:
                if not r or not r[0] or r[0].lower().startswith(("total", "statewide", "unknown")):
                    continue
                c = r[0].title()
                vals = [num(r[ih]) if ih < len(r) else None,
                        num(r[iu]) if iu is not None and iu < len(r) else None,
                        num(r[idd]) if idd is not None and idd < len(r) else None]
                out["counties"].setdefault(c, {}).setdefault(k, {})[str(y)] = vals
                got += 1
        if got:
            out["years"].append(y)
        print(f"{y}: {got} county rows")
    path = os.path.join(SITE_DATA, "flyway-harvest.json")
    with open(path, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print("wrote", path, "years:", out["years"])


if __name__ == "__main__":
    main()
