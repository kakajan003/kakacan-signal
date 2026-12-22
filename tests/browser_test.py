"""Browser test of the single-file site at iPhone size (Playwright + Chrome).
All network is answered here: synthetic exchanges + optional server files.
python tests/browser_test.py [scenario ...]   scenarios: standalone server fallback blocked"""
import json
import math
import os
import re
import sys
import time
from urllib.parse import parse_qs, urlparse

import numpy as np
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = "/tmp/kk_shots"
PIPE = "/tmp/kk_pipe"
SITE = "https://kakajan003.github.io/bot_bot/"
RAWP = "https://raw.githubusercontent.com/kakajan003/bot_bot/data/"
SRC = json.load(open(os.path.join(ROOT, "sources.json")))
SYM = {}
for coin, sp in SRC["coins"].items():
    for v, s in sp["c1"] + sp.get("c1_browser_extra", []):
        SYM[s] = coin
BASE = {"BTC": 88000, "ETH": 2950, "SOL": 140, "HYPE": 28, "XAUT": 4300, "BNB": 860, "LTC": 78, "XMR": 410, "ZEC": 520}


def market(minutes=4 * 1440 + 120):
    now = int(time.time() // 60 * 60 * 1000)
    T = now - 60000 * np.arange(minutes, 0, -1)
    out = {}
    for i, (c, b) in enumerate(BASE.items()):
        rng = np.random.default_rng(100 + i)
        x = np.empty(minutes)
        lp = math.log(b)
        mean = lp
        for k in range(minutes):
            lp += 0.0008 * rng.standard_normal() - 0.02 * (lp - mean)
            if k == minutes - 20 and c == "SOL":
                lp -= 0.03          # a sharp drop on SOL to light up the breakout bar
            mean += (lp - mean) / 1440
            x[k] = lp
        C = np.exp(x)
        O = np.r_[C[0], C[:-1]]
        H = np.maximum(O, C) * (1 + 0.0004 * np.abs(rng.standard_normal(minutes)))
        L = np.minimum(O, C) * (1 - 0.0004 * np.abs(rng.standard_normal(minutes)))
        V = rng.lognormal(1, 0.5, minutes)
        out[c] = (T, O, H, L, C, V)
    return out


MK = market()


def candles(coin, start=None, end=None, limit=1000, newest=True):
    T, O, H, L, C, V = MK[coin]
    m = np.ones(len(T), bool)
    if start is not None:
        m &= T >= start
    if end is not None:
        m &= T <= end
    idx = np.where(m)[0]
    idx = idx[-limit:] if (newest and start is None) else idx[:limit]
    return [(int(T[i]), O[i], H[i], L[i], C[i], V[i]) for i in idx]


def book(coin):
    p = MK[coin][4][-1]
    return [[f"{p * (1 - 0.0002 * (k + 1)):.6f}", f"{1 + (k % 7):.4f}"] for k in range(60)], \
           [[f"{p * (1 + 0.0002 * (k + 1)):.6f}", f"{1 + (k % 5):.4f}"] for k in range(60)]


def handler_factory(scn):
    def handle(route):
        url = route.request.url
        u = urlparse(url)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        js = lambda o, st=200: route.fulfill(status=st, content_type="application/json",
                                              headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(o))
        no = lambda st=451: route.fulfill(status=st, headers={"Access-Control-Allow-Origin": "*"}, body="blocked")
        if url.startswith(SITE):
            path = u.path[len("/bot_bot/"):] or "index.html"
            if path == "index.html":
                return route.fulfill(status=200, content_type="text/html", body=open(os.path.join(ROOT, "index.html"), encoding="utf-8").read())
            if scn == "server":
                if path == "config.json":
                    return route.fulfill(status=200, content_type="application/json", body=open(os.path.join(ROOT, "config.json")).read())
                f = os.path.join(PIPE, "srv", path)
                if os.path.exists(f):
                    return route.fulfill(status=200, content_type="text/plain" if path.endswith(".md") else "application/json", body=open(f).read())
            return no(404)
        if url.startswith(RAWP):
            f = os.path.join(PIPE, "srv", "live", os.path.basename(u.path))
            if scn == "server" and os.path.exists(f):
                return js(json.load(open(f)))
            return no(404)
        host = u.netloc
        blocked = scn == "blocked" or (scn == "fallback" and "binance" in host)
        if blocked and host not in ("www.deribit.com",):
            return no(451)
        if "binance" in host:
            s = q.get("symbol")
            coin = SYM.get(s)
            if coin is None:
                return js({"code": -1121, "msg": "Invalid symbol."}, 400)
            if u.path.endswith("/klines"):
                rows = candles(coin, int(q["startTime"]) if "startTime" in q else None, int(q["endTime"]) if "endTime" in q else None, int(q.get("limit", 500)))
                return js([[t, f"{o}", f"{h}", f"{l}", f"{c}", f"{v}", t + 59999, "0", 10, f"{v * 0.5}", "0", "0"] for t, o, h, l, c, v in rows])
            if u.path.endswith("/depth"):
                b, a = book(coin)
                return js({"bids": b, "asks": a})
            if u.path.endswith("/trades"):
                p = MK[coin][4][-1]
                now = int(time.time() * 1000)
                return js([{"time": now - k * 900, "price": f"{p}", "qty": f"{0.1 + (k % 9)}", "isBuyerMaker": k % 3 == 0} for k in range(300)])
        if host == "api.exchange.coinbase.com":
            m = re.search(r"/products/([^/]+)/(\w+)", u.path)
            coin = SYM.get(m.group(1))
            if coin is None:
                return js({"message": "NotFound"}, 404)
            if m.group(2) == "candles":
                rows = candles(coin, int(q["start"]) * 1000, int(q["end"]) * 1000, 300, newest=False)
                return js([[t // 1000, l, h, o, c, v] for t, o, h, l, c, v in reversed(rows)])
            if m.group(2) == "book":
                b, a = book(coin)
                return js({"bids": [x + [1] for x in b], "asks": [x + [1] for x in a]})
            if m.group(2) == "trades":
                p = MK[coin][4][-1]
                return js([{"time": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - k)), "price": f"{p}", "size": "0.5", "side": "buy" if k % 2 else "sell"} for k in range(200)])
        if host == "www.okx.com":
            coin = SYM.get(q.get("instId"))
            if coin is None:
                return js({"code": "51001", "msg": "Instrument ID does not exist", "data": []})
            if "candles" in u.path:
                after = int(q["after"]) if "after" in q else None
                rows = candles(coin, None, (after - 1) if after else None, int(q.get("limit", 100)))
                return js({"code": "0", "data": [[str(t), str(o), str(h), str(l), str(c), str(v), "0", "0", "1"] for t, o, h, l, c, v in reversed(rows)]})
            if "books" in u.path:
                b, a = book(coin)
                return js({"code": "0", "data": [{"bids": [x + ["0", "1"] for x in b], "asks": [x + ["0", "1"] for x in a]}]})
            if "trades" in u.path:
                p = MK[coin][4][-1]
                now = int(time.time() * 1000)
                return js({"code": "0", "data": [{"ts": str(now - k * 700), "px": str(p), "sz": "0.3", "side": "buy" if k % 2 else "sell"} for k in range(300)]})
        if host == "www.deribit.com":
            return js({"result": 88000})
        if host == "min-api.cryptocompare.com":
            return js({"Data": []})
        return no(403)
    return handle


def run(scn, pw, shots=True):
    os.makedirs(OUT, exist_ok=True)
    br = pw.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--no-sandbox"])
    ctx = br.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                         locale="tr-TR", timezone_id="Asia/Ashgabat",
                         user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1")
    ctx.route("**/*", handler_factory(scn))
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append("pageerror: " + str(e)))
    page.on("console", lambda m: errs.append("console." + m.type + ": " + m.text) if m.type == "error" and "Failed to load resource" not in m.text else None)
    t0 = time.time()
    page.goto(SITE + "index.html")
    READY = "() => { const c = document.getElementById('g-call'); return c && !c.classList.contains('pulse') && c.innerText !== '…'; }"
    page.wait_for_function(READY, timeout=60000)
    res = {"scn": scn, "load_s": round(time.time() - t0, 1)}
    res["genel_call"] = page.inner_text("#g-call")
    res["genel_sub"] = page.inner_text("#g-sub")[:220]
    res["price"] = page.inner_text("#g-price")
    res["overflow"] = page.evaluate("() => document.documentElement.scrollWidth")
    small = page.evaluate("""() => [...document.querySelectorAll('button,input,select')].filter(e => e.offsetParent !== null)
        .map(e => [e.textContent.trim().slice(0,12) || e.id || e.type, Math.round(e.getBoundingClientRect().height)]).filter(x => x[1] < 44)""")
    res["small_targets_genel"] = small
    if shots:
        page.screenshot(path=f"{OUT}/{scn}_genel.png", full_page=True)
    # switch coin + horizon
    page.click("[data-coin=SOL]")
    page.wait_for_timeout(100)
    page.wait_for_function(READY, timeout=60000)
    res["sol_breakout"] = page.inner_text("#g-brk")[:160]
    page.click("[data-h='10']")
    page.wait_for_timeout(100)
    page.wait_for_function(READY, timeout=60000)
    if shots:
        page.screenshot(path=f"{OUT}/{scn}_genel_sol.png", full_page=False)
    page.click(".tab[data-p=ef]")
    page.wait_for_function("() => ![...document.querySelectorAll('#e-grid .cell')].some(c => c.innerText.includes('…'))", timeout=90000)
    res["ef_cells"] = page.evaluate("() => [...document.querySelectorAll('#e-grid .cell b')].map(b => b.innerText).reduce((a, x) => (a[x] = (a[x]||0)+1, a), {})")
    res["ef_alerts"] = page.inner_text("#e-alerts")[:200]
    if shots:
        page.screenshot(path=f"{OUT}/{scn}_ef.png", full_page=True)
    page.click(".tab[data-p=log]")
    page.wait_for_timeout(600)
    res["log_recent"] = page.inner_text("#l-recent")[:120]
    if shots:
        page.screenshot(path=f"{OUT}/{scn}_log.png", full_page=True)
    page.click(".tab[data-p=set]")
    page.wait_for_timeout(300)
    page.fill("#s-pay", "87")
    page.dispatch_event("#s-pay", "change")
    page.wait_for_timeout(200)
    res["be_at_87"] = page.inner_text("#s-form .li:nth-child(3) b")
    page.click("#s-probe")
    page.wait_for_function("() => document.getElementById('s-probe-out').innerText.includes('CORS')", timeout=60000)
    res["probe"] = page.inner_text("#s-probe-out")[:200]
    if shots:
        page.screenshot(path=f"{OUT}/{scn}_set.png", full_page=True)
    res["overflow_max"] = max(res["overflow"], page.evaluate("() => document.documentElement.scrollWidth"))
    res["errors"] = errs[:10]
    br.close()
    return res


if __name__ == "__main__":
    scns = sys.argv[1:] or ["standalone", "server", "fallback", "blocked"]
    with sync_playwright() as pw:
        for s in scns:
            try:
                r = run(s, pw)
            except Exception as e:
                r = {"scn": s, "FAILED": str(e)[:400]}
            print(json.dumps(r, ensure_ascii=False, indent=1))
