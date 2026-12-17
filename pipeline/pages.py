"""Write one small HTML page per state and species, plus Cloudflare redirects for old links."""
import glob
import json
import os
import time

from common import ROOT, SITE_DATA, planner_files

SITE = os.path.join(ROOT, "site")
PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} | Big Game Planner</title>
<meta name="description" content="Rank {state} general-season {plural} hunting units by success, trophy {males}, public land{draw}, with maps, trends and 20 years of state harvest data.">
<link rel="stylesheet" href="/planner.css?v={v}">
</head>
<body>
<div class="ep-wrap">
<div class="ep" data-state="{code}" data-src="/data/{code}.json?v={v}">
  <header class="band"><h1>{title}</h1><p class="ep-loading">Loading harvest data…</p></header>
</div>
</div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js"></script>
<script src="/nav.js?v={v}"></script>
<script src="/account.js?v={v}"></script>
<script src="/planner.js?v={v}"></script>
</body>
</html>
"""
# Links from before the site had species pages.
OLD = {"wa": "/washington/elk/", "id": "/idaho/elk/"}


def build():
    v = time.strftime("%Y%m%d%H%M")
    made = []
    for path in planner_files():
        code = os.path.basename(path)[:-5]
        with open(path) as f:
            C = json.load(f)["config"]
        sp = C.get("species", {"key": "elk"})
        out = os.path.join(SITE, C["state"], sp["key"], "index.html")
        os.makedirs(os.path.dirname(out), exist_ok=True)
        with open(out, "w") as f:
            f.write(PAGE.format(title=C["title"], state=C["name"], plural=sp.get("plural", "elk"),
                                males=sp.get("males", "bulls"), draw=", draw odds" if C["tagMode"] == "draw" else "",
                                v=v, code=code))
        made.append("/" + C["state"] + "/" + sp["key"] + "/")
        # the hunt page: one draw hunt (opened from its hunt number), same data
        if C.get("tagMode") == "draw" or os.path.exists(os.path.join(SITE, "data", code + "-regs.json")):
            hout = os.path.join(SITE, C["state"], sp["key"], "hunt", "index.html")
            os.makedirs(os.path.dirname(hout), exist_ok=True)
            with open(hout, "w") as f:
                f.write(PAGE.format(title=C["title"], state=C["name"], plural=sp.get("plural", "elk"),
                                    males=sp.get("males", "bulls"), draw=", draw odds" if C["tagMode"] == "draw" else "",
                                    v=v, code=code).replace('data-src=', 'data-view="hunt" data-src=').replace("<h1>" + C["title"] + "</h1>", "<h1>Hunt details</h1>"))
        # the unit page: same data, opened on one unit
        uout = os.path.join(SITE, C["state"], sp["key"], "unit", "index.html")
        os.makedirs(os.path.dirname(uout), exist_ok=True)
        with open(uout, "w") as f:
            f.write(PAGE.format(title=C["title"], state=C["name"], plural=sp.get("plural", "elk"),
                                males=sp.get("males", "bulls"), draw=", draw odds" if C["tagMode"] == "draw" else "",
                                v=v, code=code).replace('data-src=', 'data-view="unit" data-src=').replace('<link rel="stylesheet" href="/planner.css', '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">\n<link rel="stylesheet" href="/planner.css').replace('<script src="/planner.js', '<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>\n<script src="/planner.js').replace("<h1>" + C["title"] + "</h1>", "<h1>" + C["unitWord"] + " details</h1>"))
    with open(os.path.join(SITE, "_redirects"), "w") as f:
        for old, new in OLD.items():
            f.write(f"/{old} {new} 301\n/{old}/ {new} 301\n/{old}/* {new} 301\n")
        for state in sorted({p.split("/")[1] for p in made}):
            first = sorted(p for p in made if p.split("/")[1] == state)
            elk = [p for p in first if p.endswith("/elk/")]
            f.write(f"/{state} {(elk or first)[0]} 302\n/{state}/ {(elk or first)[0]} 302\n")
    # keep the home page's file versions in step
    idx = os.path.join(SITE, "index.html")
    with open(idx) as f:
        s = f.read()
    import re
    s = re.sub(r"planner\.(css|js)\?v=\d+", lambda m: f"planner.{m.group(1)}?v={v}", s)
    s = re.sub(r"(account|nav)\.js\?v=\d+", lambda m: f"{m.group(1)}.js?v={v}", s)
    s = re.sub(r"data/(west|states)\.json\?v=\d+", lambda m: f"data/{m.group(1)}.json?v={v}", s)
    with open(idx, "w") as f:
        f.write(s)
    for page in ("compare", "deadlines", "account", "plan"):
        cmp = os.path.join(SITE, page, "index.html")
        if not os.path.exists(cmp):
            continue
        with open(cmp) as f:
            c = f.read()
        c = re.sub(r"(planner\.css|compare\.js|deadlines\.js|plan\.js|account\.js|account/account\.js|nav\.js)\?v=\d+", lambda m: f"{m.group(1)}?v={v}", c)
        with open(cmp, "w") as f:
            f.write(c)
    print("  wrote pages:", made)
