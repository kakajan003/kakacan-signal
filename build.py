"""Builds the single-file site: index.html (all JS, specs and icons inside).
python build.py  -> ./index.html and dist/index.html"""
import base64, hashlib, json, os, time
R = os.path.dirname(os.path.abspath(__file__))
rd = lambda p: open(os.path.join(R, p), encoding="utf-8").read()
b64 = lambda p: "data:image/png;base64," + base64.b64encode(open(os.path.join(R, p), "rb").read()).decode()

def main():
    t = rd("web/template.html")
    js = "\n".join(rd(p) for p in ("js/features.js", "js/infer.js", "js/app.js"))
    macro = [e["ms"] for e in json.load(open(os.path.join(R, "macro_calendar.json")))["events"]]
    emb = {"features": json.load(open(os.path.join(R, "features.json"))), "config": json.load(open(os.path.join(R, "config.json"))),
           "sources": json.load(open(os.path.join(R, "sources.json"))), "macro": macro,
           "built": time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime()), "js_sha": hashlib.sha1(js.encode()).hexdigest()[:12]}
    ej = json.dumps(emb, ensure_ascii=False, separators=(",", ":"))
    for bad in ("</script", "<!--"):
        assert bad not in js.lower() or bad == "<!--" and "<!--" not in js, bad
        ej = ej.replace("</", "<\\/")
    man = {"name": "Kakacan Signal", "short_name": "Kakacan", "start_url": "./index.html", "display": "standalone",
           "background_color": "#07081a", "theme_color": "#07081a", "lang": "tr",
           "icons": [{"src": b64("icons/icon-192.png"), "sizes": "192x192", "type": "image/png"}]}
    t = t.replace("<!--MANIFEST-->", "data:application/manifest+json," + json.dumps(man).replace('"', "%22").replace("#", "%23"))
    t = t.replace("<!--ICON180-->", b64("icons/apple-touch-icon.png")).replace("<!--ICON192-->", b64("icons/icon-192.png"))
    t = t.replace("<!--EMBED_JSON-->", '<script id="kk-embed" type="application/json">' + ej + "</script>")
    t = t.replace("<!--EMBED_JS-->", "<script>\n" + js + "\n</script>")
    for out in ("index.html", "dist/index.html"):
        os.makedirs(os.path.dirname(os.path.join(R, out)) or R, exist_ok=True)
        open(os.path.join(R, out), "w", encoding="utf-8").write(t)
    print(f"index.html {len(t) / 1024:.0f} KB, js sha {emb['js_sha']}")

if __name__ == "__main__":
    main()
