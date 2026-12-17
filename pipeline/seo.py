"""Search-engine pages and tags.

Run after pages.build(). It:
  * writes one page per hunting unit (site/<state>/<species>/unit/<unit>/), with that unit's
    title, description and a plain-HTML summary of its harvest figures, so Google can index
    and rank each unit on its own (the planner itself draws everything with JavaScript);
  * adds a crawlable list of every unit to each species planner page;
  * adds canonical and social-share (Open Graph) tags to every public page;
  * writes sitemap.xml and robots.txt.

Kept free of the heavy pipeline imports so it can be run on its own:  python pipeline/seo.py
"""
import glob
import html
import json
import os
import re
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SITE = os.path.join(ROOT, "site")
DATA = os.path.join(SITE, "data")
HOST = "https://biggameplanner.com"
WINDOW = 5          # years pooled for the summary figures, matching the planner's default
MIN_HUNTERS = 25    # the planner doesn't rank a unit below this; we don't quote its success either

# Pages that only show a visitor's own saved data: kept out of search results.
PRIVATE = ("account", "compare", "plan")

e = html.escape


def slug(u):
    """URL part for a unit id. Must match unitSlug() in site/planner.js."""
    return re.sub(r"[^a-z0-9]+", "-", str(u).lower()).strip("-")


def planner_files():
    return [p for p in sorted(glob.glob(os.path.join(DATA, "*-*.json")))
            if re.fullmatch(r"[a-z]{2}-[a-z]+", os.path.basename(p)[:-5])]


def pct(x):
    return f"{round(x * 100)}%"


def comma(n):
    return f"{int(round(n)):,}"


def head_tags(path, title, desc):
    url = HOST + path
    return (f'<link rel="canonical" href="{e(url)}">\n'
            f'<meta property="og:type" content="website">\n'
            f'<meta property="og:site_name" content="Big Game Planner">\n'
            f'<meta property="og:title" content="{e(title)}">\n'
            f'<meta property="og:description" content="{e(desc)}">\n'
            f'<meta property="og:url" content="{e(url)}">\n'
            f'<meta name="twitter:card" content="summary">\n')


SEO_RE = re.compile(r'<!-- seo -->.*?<!-- /seo -->\n', re.S)


def set_head(doc, path, noindex=False):
    """Insert (or refresh) the canonical / Open Graph block after the description tag."""
    doc = SEO_RE.sub("", doc)
    t = re.search(r"<title>(.*?)</title>", doc, re.S)
    d = re.search(r'<meta name="description" content="([^"]*)"', doc)
    title = html.unescape(t.group(1)) if t else "Big Game Planner"
    desc = html.unescape(d.group(1)) if d else ""
    block = '<meta name="robots" content="noindex">\n' if noindex else head_tags(path, title, desc)
    if d:
        anchor = doc.index(">", d.end() - 1) + 1
    else:
        anchor = t.end() if t else doc.index("<head>") + 6
    return doc[:anchor] + "\n<!-- seo -->\n" + block + "<!-- /seo -->\n" + doc[anchor:].lstrip("\n")


def unit_figures(S, u):
    """Per weapon (or residency group): hunters a year, animals a year and success, pooled over WINDOW seasons."""
    C = S["config"]
    cols = S["harvest"]["cols"]
    ix = {c: i for i, c in enumerate(cols)}
    last = C["lastYear"]
    years = set(range(last - WINDOW + 1, last + 1))
    out = []
    for w in C["weapons"]:
        rows = [r for r in S["harvest"]["rows"] if r[ix["method"]] == w["key"] and r[ix["unit"]] == u and r[ix["year"]] in years]
        rows = [r for r in rows if r[ix["hunters"]]]
        if not rows:
            continue
        H = sum(r[ix["harvest"]] or 0 for r in rows)
        N = sum(r[ix["hunters"]] or 0 for r in rows)
        out.append({"label": w["label"], "hunters": N / len(rows), "harvest": H / len(rows),
                    "success": H / N if N >= MIN_HUNTERS else None, "seasons": len(rows)})
    return out


def unit_page(template, S, code, info):
    C = S["config"]
    sp = C.get("species", {"key": "elk"})
    spname = sp.get("name", "Elk")
    plural = sp.get("plural", "elk")
    u = info["unit"]
    uname = f'{C["unitWord"]} {u}' + (f' {info["name"]}' if info.get("name") else "")
    path = f'/{C["state"]}/{sp["key"]}/unit/{slug(u)}/'
    figs = unit_figures(S, u)
    first = C["lastYear"] - WINDOW + 1
    span = f'{first}–{C["lastYear"]}'
    best = max((f for f in figs if f["success"] is not None), key=lambda f: f["hunters"], default=None)

    title = f'{C["name"]} {spname} {uname}: Harvest & Success'
    bits = []
    if best:
        # weapons name the season ("rifle success"); Montana and Wyoming split by residency instead
        bits.append(f'{pct(best["success"])} ' + ("" if C.get("methodWord") else best["label"].split(" (")[0].lower() + " ") + "success")
        bits.append(f'about {comma(best["hunters"])} hunters a year')
    if info.get("publicShare") is not None:
        bits.append(f'{pct(info["publicShare"])} public land')
    desc = (f'{C["name"]} {plural} hunting in {uname}' + (f' ({span}): ' + ", ".join(bits) if bits else "")
            + (". Harvest trends, maps and draw odds." if C["tagMode"] == "draw" else ". Harvest trends and maps."))

    facts = [f'{C["name"]} {plural}']
    if info.get("zone"):
        facts.append(info["zone"] + (" " + C.get("zoneWord", "zone") if C["tagMode"] == "draw" else ""))
    if info.get("publicShare") is not None:
        facts.append(pct(info["publicShare"]) + " public land")
    if info.get("areaKm2"):
        facts.append(comma(info["areaKm2"] * 0.386102) + " sq mi")

    rows = "".join(
        f'<tr><th scope="row">{e(f["label"])}</th><td>{comma(f["hunters"])}</td><td>{comma(f["harvest"])}</td>'
        f'<td>{pct(f["success"]) if f["success"] is not None else "–"}</td></tr>' for f in figs)
    table = (f'<table class="ep-seo-table"><caption>{e(uname)}, {span} average per season</caption>'
             f'<thead><tr><th scope="col">{e(C.get("methodWord", "Weapon"))}</th><th scope="col">Hunters</th>'
             f'<th scope="col">{e(spname)} taken</th><th scope="col">Success</th></tr></thead><tbody>{rows}</tbody></table>') if figs else ""
    body = (f'<header class="band"><p class="ep-crumb"><a href="/">Big Game Planner</a> / '
            f'<a href="/{C["state"]}/{sp["key"]}/">{e(C["title"])}</a> / {e(uname)}</p>'
            f'<h1>{e(C["name"])} {e(spname)} {e(uname)}</h1>'
            f'<p class="ep-take">{e(" · ".join(facts))}.</p>{table}'
            f'<p class="ep-loading">Loading maps and trends…</p></header>')

    doc = template
    doc = re.sub(r"<title>.*?</title>", f"<title>{e(title)} | Big Game Planner</title>", doc, flags=re.S)
    doc = re.sub(r'<meta name="description" content="[^"]*">', f'<meta name="description" content="{e(desc)}">', doc)
    doc = doc.replace('data-view="unit"', f'data-view="unit" data-unit="{e(u)}"', 1)
    doc = re.sub(r'<header class="band">.*?</header>', lambda m: body, doc, count=1, flags=re.S)
    return path, set_head(doc, path)


UNITS_RE = re.compile(r'<!-- units -->.*?<!-- /units -->\n', re.S)


def units_nav(S, units):
    C = S["config"]
    sp = C.get("species", {"key": "elk"})
    links = "".join(
        f'<li><a href="/{C["state"]}/{sp["key"]}/unit/{slug(x["unit"])}/">{e(C["unitWord"])} {e(x["unit"])}'
        + (f' {e(x["name"])}' if x.get("name") else "") + "</a></li>" for x in units)
    return (f'<!-- units -->\n<nav class="ep-wrap ep-allunits" aria-label="All {e(C["name"])} {e(sp.get("plural", "elk"))} {e(C["unitsWord"])}">'
            f'<details><summary>All {e(C["name"])} {e(sp.get("plural", "elk"))} {e(C["unitsWord"])} ({len(units)})</summary>'
            f'<ul>{links}</ul></details></nav>\n<!-- /units -->\n')


def build():
    today = date.today().isoformat()
    urls = []   # (path, priority)
    for p in planner_files():
        code = os.path.basename(p)[:-5]
        with open(p) as f:
            S = json.load(f)
        C = S["config"]
        sp = C.get("species", {"key": "elk"})
        base = os.path.join(SITE, C["state"], sp["key"])
        # state land (pipeline/land.py) updates public land the same way the planner does
        for lf in (f"land-{code}.json", f"land-{code[:2]}.json"):
            if os.path.exists(os.path.join(DATA, lf)):
                with open(os.path.join(DATA, lf)) as f:
                    land = json.load(f).get("units", {})
                for x in S["units"]:
                    if x["unit"] in land and land[x["unit"]].get("all") is not None:
                        x["publicShare"] = land[x["unit"]]["all"]
                break
        # species planner page: tags + crawlable list of units
        idx = os.path.join(base, "index.html")
        with open(idx) as f:
            doc = f.read()
        doc = UNITS_RE.sub("", doc)
        units = sorted(S["units"], key=lambda x: [int(t) if t.isdigit() else t for t in re.findall(r"\d+|\D+", x["unit"])])
        doc = doc.replace("</div>\n</div>\n<script", "</div>\n</div>\n" + units_nav(S, units) + "<script", 1)
        path = f'/{C["state"]}/{sp["key"]}/'
        with open(idx, "w") as f:
            f.write(set_head(doc, path))
        urls.append((path, "0.9"))
        # the hash-driven unit page stays for old links, but out of the index (each unit has its own page now)
        uidx = os.path.join(base, "unit", "index.html")
        with open(uidx) as f:
            template = f.read()
        with open(uidx, "w") as f:
            f.write(set_head(template, path + "unit/", noindex=True))
        # clear out unit pages from an earlier build (a unit can be renumbered or dropped)
        for old in glob.glob(os.path.join(base, "unit", "*", "index.html")):
            os.remove(old)
            os.rmdir(os.path.dirname(old))
        for info in units:
            upath, udoc = unit_page(template, S, code, info)
            out = os.path.join(SITE, upath.strip("/"), "index.html")
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, "w") as f:
                f.write(udoc)
            urls.append((upath, "0.6"))
    # the other pages
    for page in sorted(glob.glob(os.path.join(SITE, "**", "index.html"), recursive=True)):
        rel = os.path.relpath(os.path.dirname(page), SITE).replace(os.sep, "/")
        path = "/" if rel == "." else "/" + rel + "/"
        if any(path == u for u, _ in urls) or "/unit/" in path:
            continue
        with open(page) as f:
            doc = f.read()
        private = rel in PRIVATE
        with open(page, "w") as f:
            f.write(set_head(doc, path, noindex=private))
        if not private:
            urls.append((path, "1.0" if path == "/" else "0.8"))
    urls.sort(key=lambda x: (x[0] != "/", -float(x[1]), x[0]))
    with open(os.path.join(SITE, "sitemap.xml"), "w") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n')
        for u, pr in urls:
            f.write(f"  <url><loc>{HOST}{u}</loc><lastmod>{today}</lastmod><priority>{pr}</priority></url>\n")
        f.write("</urlset>\n")
    with open(os.path.join(SITE, "robots.txt"), "w") as f:
        f.write(f"User-agent: *\nDisallow: /api/\n\nSitemap: {HOST}/sitemap.xml\n")
    print(f"  seo: {len(urls)} pages in the sitemap")


if __name__ == "__main__":
    build()
