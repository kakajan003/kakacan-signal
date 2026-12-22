"""The shipped single-file index.html must contain exactly the tested JS
(js/features.js, js/infer.js, js/app.js) and the current specs."""
import json, os, re, sys
R = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
html = open(os.path.join(R, "index.html"), encoding="utf-8").read()
js = re.findall(r"<script>\n(.*?)\n</script>", html, re.S)
src = "\n".join(open(os.path.join(R, p), encoding="utf-8").read() for p in ("js/features.js", "js/infer.js", "js/app.js"))
emb = json.loads(re.search(r'<script id="kk-embed" type="application/json">(.*?)</script>', html, re.S).group(1).replace("<\\/", "</"))
ok = len(js) == 1 and js[0] == src and emb["features"] == json.load(open(os.path.join(R, "features.json"))) \
     and emb["config"] == json.load(open(os.path.join(R, "config.json"))) and emb["sources"] == json.load(open(os.path.join(R, "sources.json")))
ext = re.findall(r'<script[^>]+src=|<link[^>]+href="(?!data:)', html)
print(f"build check: single inline script={len(js) == 1}, identical to tested sources={ok}, external files referenced={len(ext)}")
sys.exit(0 if ok and not ext else 1)
