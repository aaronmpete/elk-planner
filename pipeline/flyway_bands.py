"""Band recoveries for the Flyway Forecast: where the ducks and geese shot in each area were banded, and when.

Source: USGS Bird Banding Laboratory, North American Bird Banding Program dataset on ScienceBase (public domain).
Gamebird locations in the release are generalized to 1-degree blocks, which is fine at flyway scale.

How it works:
  1. Find the newest "North American Bird Banding Program Dataset" item on ScienceBase and list its files.
  2. Stream the waterfowl file(s): pass 1 keeps encounters of ducks and geese shot in WA, OR, ID and MT;
     pass 2 finds where each of those bands was put on.
  3. Writes site/data/flyway-bands.json: for each hunting area (encounters within ~1.5 degrees), banding origins
     counted by 1-degree block and region, and recoveries by month, split ducks / geese.
  4. Writes site/data/flyway-flows.json, the flyway map layer: banding block -> shot block -> month counts, split
     ducks / geese. "in" = shot in WA/OR/ID/MT (where those birds were banded); "out" = banded in WA/OR/ID/MT and
     shot somewhere else in the west (where birds raised or staging here end up).

Column names are matched loosely because they change between releases; the first lines of each file are
printed so the log shows what was found. Run: python pipeline/flyway_bands.py
"""
import csv
import io
import json
import math
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import CACHE, ROOT, SITE_DATA, get_json  # noqa: E402

SB = "https://www.sciencebase.gov/catalog"
ITEM_OF = {}  # file name -> ScienceBase item id
ROW_OF = {}  # file name -> ScienceBase cloud file reference, for a temporary download link
GRAPHQL = "https://api.sciencebase.gov/graphql"


def cloud_link(name):
    """Temporary S3 link for a cloud-stored public file (what ScienceBase's download page asks for)."""
    row = ROW_OF.get(name)
    if not row:
        return None
    q = "query getS3DownloadUrl($input: SaveFileInputs){ getS3DownloadUrl(input: $input){ downloadUri } }"
    body = json.dumps({"query": q, "variables": {"input": {"selectedRows": [row]}}}).encode()
    req = urllib.request.Request(GRAPHQL, data=body, headers={"Content-Type": "application/json", "User-Agent": "elk-planner data build"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            j = json.loads(r.read())
        link = ((j.get("data") or {}).get("getS3DownloadUrl") or [{}])[0].get("downloadUri")
        print("  cloud link:", "ok" if link else j, flush=True)
        return link
    except Exception as e:
        print("  cloud link failed:", e, flush=True)
        return None
STATES = {"US-WA", "US-OR", "US-ID", "US-MT", "WA", "OR", "ID", "MT"}
GEESE = re.compile(r"goose|brant|swan", re.I)
WATERFOWL = re.compile(r"duck|teal|wigeon|mallard|pintail|gadwall|shoveler|goose|swan|scaup|canvasback|redhead|"
                       r"bufflehead|goldeneye|merganser|brant|scoter|eider|whistling", re.I)
csv.field_size_limit(10 ** 8)


def areas():
    src = open(os.path.join(ROOT, "functions", "api", "_flyway.js")).read()
    block = src[src.index("export const AREAS"):src.index("];", src.index("export const AREAS"))]
    return [{"id": m.group(1), "lat": float(m.group(2)), "lon": float(m.group(3))}
            for m in re.finditer(r"id: '(\w+)', lat: ([\d.-]+), lon: ([\d.-]+)(, up: 1)?", block) if not m.group(4)]


def inbox(lat, lon):
    return 41.5 <= lat <= 49.5 and -125 <= lon <= -104


def find_item():
    r = get_json(f"{SB}/items", {"q": "North American Bird Banding Program Dataset", "format": "json", "max": 40, "fields": "title,dateCreated"})
    items = [i for i in r.get("items", []) if re.match(r"North American Bird Banding Program Dataset 1960-\d{4}", i.get("title", ""))]
    items.sort(key=lambda i: re.search(r"1960-(\d{4})", i["title"]).group(1), reverse=True)
    if not items:
        raise SystemExit("no banding dataset found on ScienceBase")
    return items


def files_of(item_id, depth=0):
    it = get_json(f"{SB}/item/{item_id}", {"format": "json"})
    out = []
    for f in it.get("files", []):
        n = f.get("name")
        # big files open a web app at their ScienceBase link; their S3 bucket and key give a direct download
        b, k = f.get("bucket"), f.get("key")
        plain = f.get("url") or f.get("downloadUri")
        if b and k and f.get("cuid"):
            ROW_OF[n] = {"cuid": f["cuid"], "key": k, "title": f.get("title") or "", "useForPreview": bool(f.get("useForPreview"))}
        out.append((n, plain, f.get("size"), plain, item_id))

    if depth < 2:
        kids = get_json(f"{SB}/items", {"parentId": item_id, "format": "json", "max": 100, "fields": "title"})
        for k in kids.get("items", []):
            out += files_of(k["id"], depth + 1)
    return out


def download(url, name, alt=None):
    url = cloud_link(name) or url
    os.makedirs(os.path.join(CACHE, "bbl"), exist_ok=True)
    path = os.path.join(CACHE, "bbl", name)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return path
    for i in range(4):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "elk-planner data build"})
            with urllib.request.urlopen(req, timeout=600) as r, open(path + ".part", "wb") as fh:
                while True:
                    b = r.read(1 << 20)
                    if not b:
                        break
                    fh.write(b)
            with open(path + ".part", "rb") as fh:
                head = fh.read(4)
            if name.lower().endswith(".zip") and head[:2] != b"PK":
                with open(path + ".part", "rb") as fh:
                    print("  not a zip from", url, ":", fh.read(300), flush=True)
                os.remove(path + ".part")
                if alt and alt != url:
                    url, alt = alt, None
                    continue
                raise RuntimeError("not a zip: " + name)
            os.replace(path + ".part", path)
            return path
        except Exception as e:
            print("  download retry:", e, flush=True)
            time.sleep(20 * (i + 1))
    # last resort: ScienceBase's own client, which knows how to fetch cloud-stored files
    try:
        import sciencebasepy
        sb = sciencebasepy.SbSession()
        item = sb.get_item(ITEM_OF.get(name))
        print("  sciencebasepy methods:", [m for m in dir(sb) if "download" in m or "cloud" in m or "s3" in m.lower()], flush=True)
        for meth in ("download_cloud_files", "download_files_from_cloud"):
            if hasattr(sb, meth):
                fi = [f for f in sb.get_item_file_info(item) if f.get("name") == name]
                getattr(sb, meth)(fi, os.path.join(CACHE, "bbl"))
                if os.path.exists(path) and os.path.getsize(path) > 0:
                    return path
        sb.download_file(ITEM_OF.get(name) and next(f["url"] for f in sb.get_item_file_info(item) if f.get("name") == name), name, os.path.join(CACHE, "bbl"))
        if os.path.exists(path) and os.path.getsize(path) > 0:
            return path
    except Exception as e:
        print("  sciencebasepy failed:", repr(e)[:400], flush=True)
    raise RuntimeError("download failed: " + name)


def rows(path):
    """Yield dict rows from a .csv or every .csv inside a .zip."""
    if path.endswith(".zip"):
        with zipfile.ZipFile(path) as z:
            for n in z.namelist():
                if n.lower().endswith((".csv", ".txt")):
                    with z.open(n) as fh:
                        yield from csv.DictReader(io.TextIOWrapper(fh, "utf-8", errors="replace"))
    else:
        with open(path, newline="", encoding="utf-8", errors="replace") as fh:
            yield from csv.DictReader(fh)


def col(header, *pats):
    for p in pats:
        for h in header:
            if re.fullmatch(p, h, re.I):
                return h
    for p in pats:
        for h in header:
            if re.search(p, h, re.I):
                return h
    return None


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def main():
    # newest release whose duck and goose file downloads directly (the newest ones sit in ScienceBase's cloud
    # store, which needs a login); a release or two older only lacks the latest seasons
    files = None
    for it in find_item()[:5]:
        fl = files_of(it["id"])
        wf = [f for f in fl if f[0] and re.search(r"grp_0?1-10|grp_01|waterfowl", f[0], re.I) and f[0].lower().endswith(".zip")]
        direct = [f for f in wf if f[0] not in ROW_OF and f[1] and "/catalog/file/get/" in f[1]]
        print("dataset:", it["title"], "| waterfowl file direct:", bool(direct), [f[0] for f in wf][:3], flush=True)
        if direct:
            files = fl
            break
    if files is None:
        raise SystemExit("no release with a directly downloadable waterfowl file")
    ITEM_OF.update({f[0]: f[4] for f in files})
    files = [(n, u, sz, alt) for n, u, sz, alt, _ in files]
    for n, u, sz, alt in files:
        print(f"  file: {n}  {round((sz or 0) / 1e6)} MB  {u}", flush=True)
    readme = next(((n, u, alt) for n, u, sz, alt in files if n and n.lower().startswith("readme")), None)
    if readme:
        print(open(download(readme[1], readme[0], readme[2]), errors="replace").read()[:6000], flush=True)
    # species lookup table, if the release has one
    species = {}
    sp_file = next(((n, u, alt) for n, u, sz, alt in files if n and re.search(r"species|lookup", n, re.I) and n.lower().endswith((".csv", ".zip"))), None)
    if sp_file:
        path = download(sp_file[1], sp_file[0], sp_file[2])
        members = zipfile.ZipFile(path).namelist() if path.endswith(".zip") else [path]
        print("lookups:", members, flush=True)
        with zipfile.ZipFile(path) as z:
            for m in members:
                if re.search(r"species", m, re.I) and m.lower().endswith(".csv"):
                    for r in csv.DictReader(io.TextIOWrapper(z.open(m), "utf-8", errors="replace")):
                        h = list(r.keys())
                        k, nm = col(h, r"species_id", r"sp.*id", r"aou"), col(h, r"species_name", r"common_name", r"name")
                        if k and nm:
                            species[r[k].strip()] = r[nm].strip()
        print("species table:", len(species), "entries", flush=True)
    # data files: prefer ones whose name says waterfowl / ducks / geese; otherwise every big csv/zip
    data = [(n, u, sz, alt) for n, u, sz, alt in files if n and n.lower().endswith((".csv", ".zip")) and not re.search(r"species|age|sex|code|status|type|condition|lookup|readme|shp|block", n, re.I)]
    # groups 01-10 hold every duck, goose and swan (see the dataset README); BAND_GROUP overrides
    wf = [f for f in data if re.search(r"waterfowl|duck|geese|goose|anatid|gamebird|" + (os.environ.get("BAND_GROUP") or r"grp_01-10"), f[0], re.I)]
    data = wf or data
    print("using:", [f[0] for f in data], flush=True)
    total = sum(f[2] or 0 for f in data)
    print("total download:", round(total / 1e9, 1), "GB", flush=True)
    if total > 9e9:
        raise SystemExit("too big for one runner; narrow the file choice (see the file list above)")

    A = areas()
    shot = {}  # band -> encounter info
    away = {}  # band -> (lat, lon, month, is_goose) for birds shot elsewhere in the west
    first = True
    for n, u, sz, alt in data:
        path = download(u, n, alt)
        cols = None
        for r in rows(path):
            if cols is None:
                h = list(r.keys())
                cols = {
                    "band": col(h, r"band", r"original_band", r"band_num.*"),
                    "type": col(h, r"event_type", r"record_type", r"type"),
                    "how": col(h, r"how_obtained.*code", r"how_obtained.*", r"how.*"),
                    "sp": col(h, r"species_id", r"species.*id", r"sp.*"),
                    "spname": col(h, r"species_name", r".*species.*name.*"),
                    "lat": col(h, r"lat_dd", r"lat.*decimal.*", r".*lat.*"),
                    "lon": col(h, r"lon_dd", r"lon.*decimal.*", r".*lon.*"),
                    "month": col(h, r"event_month", r"month", r".*month.*"),
                    "year": col(h, r"event_year", r"year", r".*year.*"),
                    "date": col(h, r"event_date", r".*date.*"),
                    "region": col(h, r"iso_subdivision", r"state.*", r".*subdivision.*", r"region"),
                }
                print(n, "columns:", h[:40], flush=True)
                print("matched:", cols, flush=True)
            if first:
                print("sample:", dict(list(r.items())[:20]), flush=True)
                first = False
            sp = (r.get(cols["spname"]) or "").strip() if cols.get("spname") else species.get((r.get(cols["sp"]) or "").strip(), r.get(cols["sp"]) or "")
            if species and not WATERFOWL.search(sp):
                continue
            t = (r.get(cols["type"]) or "").strip().upper()
            if t and not t.startswith("E"):
                continue
            how = (r.get(cols["how"]) or "").strip()
            if how and how.lstrip("0") not in ("1", ""):  # 1 = shot
                continue
            lat, lon = num(r.get(cols["lat"])), num(r.get(cols["lon"]))
            if lat is None or lon is None:
                continue
            m = r.get(cols["month"]) or (r.get(cols["date"]) or "")[5:7]
            mi = int(m) if str(m).isdigit() and 1 <= int(m) <= 12 else None  # 92-99 are inexact-date codes
            if not inbox(lat, lon):
                if 14 <= lat <= 72 and -170 <= lon <= -95:
                    away[(r.get(cols["band"]) or "").strip()] = (lat, lon, mi, bool(GEESE.search(sp)))
                continue
            nm = re.sub(r"^(greenhead|drake|hen)\s+", "", sp.strip(), flags=re.I).title().replace("Canadian Goose", "Canada Goose")
            shot[(r.get(cols["band"]) or "").strip()] = {"lat": lat, "lon": lon, "m": mi, "g": bool(GEESE.search(sp)), "sp": nm}
    print("shot encounters in WA/OR/ID/MT:", len(shot), "| elsewhere in the west:", len(away), flush=True)
    # pass 2: where those bands went on
    origin = {}
    born = {}  # birds shot elsewhere that were banded inside the 4-state box
    for n, u, sz, alt in data:
        path = download(u, n, alt)
        for r in rows(path):
            b = (r.get(cols["band"]) or "").strip()
            here = b in shot and b not in origin
            if not here and (b not in away or b in born):
                continue
            t = (r.get(cols["type"]) or "").strip().upper()
            if t and not t.startswith("B"):
                continue
            lat, lon = num(r.get(cols["lat"])), num(r.get(cols["lon"]))
            if lat is None or lon is None or abs(lat) >= 72 or abs(lon) >= 179:  # skip placeholder coordinates
                continue
            if here:
                origin[b] = (lat, lon, (r.get(cols["region"]) or "").strip().upper())
            elif inbox(lat, lon):
                born[b] = (lat, lon)
    print("with banding location:", len(origin), "| banded here, shot elsewhere:", len(born), flush=True)

    def region(lat, lon, reg):
        if reg:
            return reg.replace("US-", "").replace("CA-", "")
        return f"{round(lat)},{round(lon)}"

    out = {"source": "USGS Bird Banding Laboratory (North American Bird Banding Program)", "areas": {}}
    for a in A:
        near = [(b, e) for b, e in shot.items() if abs(e["lat"] - a["lat"]) <= 1.5 and abs(e["lon"] - a["lon"]) <= 2.0]
        res = {}
        for grp, gname in ((False, "ducks"), (True, "geese")):
            sel = [(b, e) for b, e in near if e["g"] == grp]
            months = Counter(e["m"] for _, e in sel if e["m"])
            blocks, regions, dist = Counter(), Counter(), []
            for b, e in sel:
                o = origin.get(b)
                if not o:
                    continue
                blocks[(math.floor(o[0]) + 0.5, math.floor(o[1]) + 0.5)] += 1
                regions[region(*o)] += 1
                dist.append(math.hypot((o[1] - e["lon"]) * 75, (o[0] - e["lat"]) * 111))
            res[gname] = {"n": len(sel), "months": {str(k): v for k, v in sorted(months.items())},
                          "regions": regions.most_common(12),
                          "blocks": [[lat, lon, c] for (lat, lon), c in blocks.most_common(150)],
                          "median_km": round(sorted(dist)[len(dist) // 2]) if dist else None,
                          "species": Counter(e["sp"] for _, e in sel).most_common(8)}
        out["areas"][a["id"]] = res
    path = os.path.join(SITE_DATA, "flyway-bands.json")
    with open(path, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print("wrote", path)
    write_flows(shot, origin, away, born)


def blk(v):
    return math.floor(v) + 0.5


def write_flows(shot, origin, away, born, cap=2500):
    """Map layer: 1-degree banding block -> 1-degree shot block, by month, ducks and geese apart."""
    fl = {g: {"in": Counter(), "out": Counter()} for g in ("ducks", "geese")}
    for b, e in shot.items():
        o = origin.get(b)
        if o:
            k = (blk(o[0]), blk(o[1]), blk(e["lat"]), blk(e["lon"]), e["m"] or 0)
            if k[:2] != k[2:4]:  # banded and shot in the same block: local birds, no line to draw
                fl["geese" if e["g"] else "ducks"]["in"][k] += 1
    for b, (lat, lon, m, g) in away.items():
        o = born.get(b)
        if o:
            fl["geese" if g else "ducks"]["out"][(blk(o[0]), blk(o[1]), blk(lat), blk(lon), m or 0)] += 1
    out = {"source": "USGS Bird Banding Laboratory (North American Bird Banding Program)", "groups": {}}
    for g, d in fl.items():
        out["groups"][g] = {}
        for k, c in d.items():
            months = Counter()
            for key, n in c.items():
                months[key[4]] += n
            top = [list(key) + [n] for key, n in c.most_common(cap)]
            out["groups"][g][k] = {"flows": top, "months": {str(m): n for m, n in sorted(months.items())}, "n": sum(c.values())}
            print(f"flows {g} {k}: {len(c)} block pairs, {sum(c.values())} birds, kept {len(top)}", flush=True)
    path = os.path.join(SITE_DATA, "flyway-flows.json")
    with open(path, "w") as fh:
        json.dump(out, fh, separators=(",", ":"))
    print("wrote", path, os.path.getsize(path) // 1000, "KB")


if __name__ == "__main__":
    main()
