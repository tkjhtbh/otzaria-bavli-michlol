#!/usr/bin/env python3
"""
find_source.py — מאתר מקור לנתוני המכלול בזמן בנייה, לפי סדר העדפה:
  1. --zim-url שניתן במפורש (קובץ .zim, או ארכיון zip/7z/rar שמכיל אותו).
  2. --zim-path מקומי.
  3. קישור לקובץ ZIM שמופיע בדפי ההורדה של המכלול ("המכלול:להורדה", "המכלול:לא מקוון").
  4. קטלוג Kiwix.
  5. ה-API של המכלול (MediaWiki) — שליפת דפים בודדים.
מדפיס בשורה האחרונה JSON: {"mode": "zim", "path": ...} או {"mode": "api", "url": ...}.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request
import zipfile

UA = "OtzariaBavliMichlolBuilder/1.0 (offline plugin data build)"
API_CANDIDATES = [
    "https://www.hamichlol.org.il/w/api.php",
    "https://hamichlol.org.il/w/api.php",
]
DOWNLOAD_PAGES = ["המכלול:להורדה", "המכלול:לא מקוון", "המכלול:אופליין"]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def http_get(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def download(url, dest):
    log(f"מוריד {url}")
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=120) as r, open(dest, "wb") as f:
        shutil.copyfileobj(r, f, length=1 << 20)
    log(f"  {os.path.getsize(dest) / 1048576:.1f}MB")
    return dest


def extract_zim(path, work):
    """קובץ שהורד → נתיב ל-.zim (פותח ארכיונים)."""
    with open(path, "rb") as f:
        magic = f.read(8)
    if magic[:4] == b"ZIM\x04" or path.endswith(".zim"):
        return path
    out = os.path.join(work, "zim-extract")
    os.makedirs(out, exist_ok=True)
    if magic[:2] == b"PK":
        with zipfile.ZipFile(path) as z:
            z.extractall(out)
    else:
        # 7z / rar — 7z מותקן ב-ubuntu runners (p7zip-full)
        subprocess.run(["7z", "x", "-y", "-o" + out, path], check=True, stdout=subprocess.DEVNULL)
    for root, _dirs, files in os.walk(out):
        for fn in files:
            if fn.endswith(".zim"):
                return os.path.join(root, fn)
    # ZIM מפוצל (zimaa, zimab...) — מאחדים
    parts = sorted(
        os.path.join(r, f) for r, _d, fs in os.walk(out) for f in fs if re.search(r"\.zim[a-z]{2}$", f)
    )
    if parts:
        joined = os.path.join(work, "hamichlol.zim")
        with open(joined, "wb") as w:
            for p in parts:
                with open(p, "rb") as r:
                    shutil.copyfileobj(r, w, length=1 << 20)
        return joined
    raise RuntimeError("לא נמצא קובץ zim בארכיון")


def find_api():
    for url in API_CANDIDATES:
        try:
            data = json.loads(http_get(url + "?action=query&meta=siteinfo&format=json", 30))
            name = data["query"]["general"]["sitename"]
            log(f"API זמין: {url} ({name})")
            return url
        except Exception as ex:  # noqa: BLE001
            log(f"API לא זמין: {url}: {ex}")
    return None


def links_on_page(api, title):
    q = urllib.parse.urlencode({"action": "parse", "page": title, "prop": "externallinks|text",
                                "format": "json", "formatversion": 2, "redirects": 1})
    try:
        data = json.loads(http_get(api + "?" + q, 60))
    except Exception as ex:  # noqa: BLE001
        log(f"  {title}: {ex}")
        return []
    p = data.get("parse") or {}
    links = list(p.get("externallinks", []))
    links += re.findall(r'href="([^"]+)"', p.get("text", ""))
    return links


def zim_links_from_site(api):
    found = []
    for page in DOWNLOAD_PAGES:
        for href in links_on_page(api, page):
            h = href.replace("&amp;", "&")
            if h.startswith("//"):
                h = "https:" + h
            low = urllib.parse.unquote(h).lower()
            if re.search(r"\.(zim|zip|7z|rar)(\?|$)", low) or "zim" in low:
                if h.startswith("http") and h not in found:
                    found.append(h)
    log(f"קישורים אפשריים לקובץ ZIM באתר: {found}")
    # עדיפות: .zim ישיר, אחר כך ארכיון שהשם שלו מזכיר zim.
    found.sort(key=lambda u: (0 if u.lower().split("?")[0].endswith(".zim") else 1 if "zim" in u.lower() else 2))
    return found


def zim_links_from_kiwix():
    out = []
    for q in ("hamichlol", "michlol", "המכלול"):
        url = "https://library.kiwix.org/catalog/v2/entries?" + urllib.parse.urlencode({"q": q, "count": 20})
        try:
            xml = http_get(url, 30).decode("utf-8", "replace")
        except Exception as ex:  # noqa: BLE001
            log(f"קטלוג Kiwix לא זמין: {ex}")
            return out
        for h in re.findall(r'href="([^"]+\.zim(?:\.meta4)?)"', xml):
            h = h.replace(".meta4", "")
            if h not in out:
                out.append(h)
    log(f"קישורים מקטלוג Kiwix: {out}")
    return out


def local_name(url):
    """שם הקובץ מתוך הקישור (נשמר ב-build-info כמקור), או download.bin."""
    import urllib.parse
    name = os.path.basename(urllib.parse.urlparse(url).path)
    return name if re.fullmatch(r"[\w.\-]+", name or "") else "download.bin"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", default="work")
    ap.add_argument("--zim-url", default="")
    ap.add_argument("--zim-path", default="")
    ap.add_argument("--prefer", choices=["zim", "api"], default="zim")
    a = ap.parse_args()
    os.makedirs(a.work, exist_ok=True)

    def emit(obj):
        print(json.dumps(obj, ensure_ascii=False))
        sys.exit(0)

    if a.zim_path:
        emit({"mode": "zim", "path": a.zim_path})
    if a.zim_url:
        emit({"mode": "zim", "path": extract_zim(download(a.zim_url, os.path.join(a.work, local_name(a.zim_url))), a.work)})

    api = find_api()
    if a.prefer == "zim":
        candidates = (zim_links_from_site(api) if api else []) + zim_links_from_kiwix()
        for url in candidates:
            try:
                path = extract_zim(download(url, os.path.join(a.work, local_name(url))), a.work)
                emit({"mode": "zim", "path": path, "url": url})
            except Exception as ex:  # noqa: BLE001
                log(f"  נכשל: {url}: {ex}")
    if api:
        emit({"mode": "api", "url": api})
    log("לא נמצא מקור לנתוני המכלול (לא ZIM ולא API).")
    sys.exit(2)


if __name__ == "__main__":
    main()
