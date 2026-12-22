/* Kakacan Signal - phone app (single file build).
   Live data -> the same features as training (KF) -> exported models + meta
   layer (KI). Skipping (PAS) is the default answer. Works without the server
   (live indicators only) and with it (models, forward track record). */
"use strict";
const EMB = JSON.parse(document.getElementById("kk-embed").textContent);
const OWNER = EMB.config.repo.owner, REPO = EMB.config.repo.name, BR = EMB.config.repo.data_branch || "data";
const RAW = `https://raw.githubusercontent.com/${OWNER}/${REPO}/${BR}/`;
const RAWM = `https://raw.githubusercontent.com/${OWNER}/${REPO}/main/`;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nz = a => (a || []).map(v => (v === null ? NaN : v));
const fin = x => typeof x === "number" && isFinite(x);
const fmt = (x, d = 2) => !fin(x) ? "—" : x.toLocaleString("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (x, d = 1) => !fin(x) ? "—" : (x < 0 ? "-%" : "%") + fmt(Math.abs(x) * 100, d);
const hhmm = ms => new Date(ms).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
const pxf = p => fmt(p, p >= 1000 ? 0 : p >= 10 ? 2 : 4);
const DEF = { payout: null, minProb: 0, mode: EMB.config.event_window_mode || "rolling", blur: 28, coins: {}, hz: {} };
let SET = DEF;
try { SET = Object.assign({}, DEF, JSON.parse(localStorage.getItem("kk_set") || "{}")); } catch (e) { }
const ST = { coin: "BTC", h: 30, mem: {}, src: {}, x: {}, server: false, warn: [], bad: {} };
const MIN = 60000;
const NOWM = () => Math.floor(Date.now() / MIN) * MIN;

function haptic() { try { $("hap").click(); } catch (e) { } }
function saveSet() { try { localStorage.setItem("kk_set", JSON.stringify(SET)); } catch (e) { } }
const payout = () => SET.payout || ST.cfg.payout;

/* ---------------- network: timeout + max 4 parallel requests ---------------- */
const POOL = { n: 0, q: [], max: 4 };
async function limited(fn) {
  while (POOL.n >= POOL.max) await new Promise(r => POOL.q.push(r));
  POOL.n++;
  try { return await fn(); } finally { POOL.n--; const r = POOL.q.shift(); if (r) r(); }
}
function j(url, ms = 12000, opt) {
  return limited(async () => {
    const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
    try {
      const r = await fetch(url, Object.assign({ signal: c.signal, cache: "no-store" }, opt || {}));
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) { throw new Error(e.name === "AbortError" ? "zaman aşımı" : e.message); }
    finally { clearTimeout(t); }
  });
}
const mark = (g, n, ok) => { ST.src[g + ": " + n] = ok; };

/* ---------------- small IndexedDB cache for candles ---------------- */
let DBP = null;
function idb() {
  if (DBP) return DBP;
  DBP = new Promise(res => {
    try { const r = indexedDB.open("kakacan", 1); r.onupgradeneeded = () => r.result.createObjectStore("c1"); r.onsuccess = () => res(r.result); r.onerror = () => res(null); }
    catch (e) { res(null); }
  });
  return DBP;
}
async function idbGet(k) {
  const d = await idb(); if (!d) return null;
  return new Promise(res => { try { const q = d.transaction("c1").objectStore("c1").get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } });
}
async function idbPut(k, v) { const d = await idb(); if (!d) return; try { d.transaction("c1", "readwrite").objectStore("c1").put(v, k); } catch (e) { } }
async function idbClear() { const d = await idb(); if (!d) return; try { d.transaction("c1", "readwrite").objectStore("c1").clear(); } catch (e) { } }

/* ---------------- candles: [[T, O, H, L, C, V, TB]] ascending, closed only ---------------- */
const BN = ["https://data-api.binance.vision", "https://api.binance.com"];
const FETCH = {
  async binance(s, n, since) {
    let err;
    for (const host of BN) {
      try {
        let out = [];
        if (since) {
          let st = since;
          for (let p = 0; p < 6; p++) {
            const d = await j(`${host}/api/v3/klines?symbol=${s}&interval=1m&limit=1000&startTime=${st}`);
            if (!Array.isArray(d) || !d.length) break;
            out = out.concat(d.map(k => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5], +k[9]]));
            st = d[d.length - 1][0] + MIN; if (d.length < 1000) break;
          }
        } else {
          let end = NOWM() - 1;
          for (let p = 0; p < 6 && out.length < n; p++) {
            const d = await j(`${host}/api/v3/klines?symbol=${s}&interval=1m&limit=1000&endTime=${end}`);
            if (!Array.isArray(d) || !d.length) break;
            out = d.map(k => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5], +k[9]]).concat(out); end = d[0][0] - 1;
            if (d.length < 1000) break;
          }
        }
        return out;
      } catch (e) { err = e; }
    }
    throw err || new Error("binance");
  },
  async coinbase(s, n, since) {
    const out = {}; const now = NOWM() / 1000;
    const pages = since ? Math.ceil((now - since / 1000) / 18000) : Math.ceil(n / 300);
    let end = now;
    for (let p = 0; p < Math.min(pages, 12); p++) {
      const st = end - 300 * 60;
      const d = await j(`https://api.exchange.coinbase.com/products/${s}/candles?granularity=60&start=${st}&end=${end - 60}`);
      if (!Array.isArray(d)) throw new Error("coinbase biçimi");
      for (const [t, lo, hi, op, cl, v] of d) out[t * 1000] = [t * 1000, op, hi, lo, cl, v, NaN];
      end = st;
    }
    return Object.values(out).sort((a, b) => a[0] - b[0]);
  },
  async okx(s, n, since) {
    let out = [], after = "";
    const need = since ? Math.ceil((NOWM() - since) / MIN) + 1 : n;
    for (let p = 0; p < 24 && out.length < need; p++) {
      const hist = out.length >= 1200;
      const d = await j(`https://www.okx.com/api/v5/market/${hist ? "history-candles" : "candles"}?instId=${s}&bar=1m&limit=${hist ? 100 : 300}${after ? "&after=" + after : ""}`);
      if (!d || d.code !== "0" || !d.data.length) break;
      out = d.data.filter(k => k[8] !== "0").map(k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[5], NaN]).reverse().concat(out);
      after = d.data[d.data.length - 1][0];
    }
    return out;
  },
  async kraken(s, n, since) {
    const d = await j(`https://api.kraken.com/0/public/OHLC?pair=${s}&interval=1${since ? "&since=" + Math.floor(since / 1000 - 60) : ""}`);
    if (d.error && d.error.length) throw new Error(d.error[0]);
    const k = Object.keys(d.result).find(x => x !== "last");
    return d.result[k].map(r => [r[0] * 1000, +r[1], +r[2], +r[3], +r[4], +r[6], NaN]);
  },
  async hyperliquid(s, n, since) {
    const now = Date.now();
    const d = await j("https://api.hyperliquid.xyz/info", 12000, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "candleSnapshot", req: { coin: s, interval: "1m", startTime: since || now - n * MIN, endTime: now } }) });
    return d.map(r => [r.t, +r.o, +r.h, +r.l, +r.c, +r.v, NaN]);
  },
  async gate(s, n, since) {
    let out = [], to = Math.floor(NOWM() / 1000);
    const need = since ? Math.ceil((NOWM() - since) / MIN) : n;
    for (let p = 0; p < 5 && out.length < need; p++) {
      const d = await j(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${s}&interval=1m&to=${to}&limit=1000`);
      if (!Array.isArray(d) || !d.length) break;
      out = d.filter(r => String(r[7]) !== "false").map(r => [r[0] * 1000, +r[5], +r[3], +r[4], +r[2], +r[6], NaN]).concat(out);
      to = +d[0][0] - 60;
    }
    return out;
  },
  async mexc(s, n, since) {
    let out = [], end = NOWM() - 1;
    const need = since ? Math.ceil((NOWM() - since) / MIN) : n;
    for (let p = 0; p < 6 && out.length < need; p++) {
      const d = await j(`https://api.mexc.com/api/v3/klines?symbol=${s}&interval=1m&limit=1000&endTime=${end}`);
      if (!Array.isArray(d) || !d.length) break;
      out = d.map(k => [k[0], +k[1], +k[2], +k[3], +k[4], +k[5], NaN]).concat(out); end = d[0][0] - 1;
      if (d.length < 1000) break;
    }
    return out;
  },
  async bybit(s, n, since) {
    let out = [], end = NOWM() - 1;
    const need = since ? Math.ceil((NOWM() - since) / MIN) : n;
    for (let p = 0; p < 6 && out.length < need; p++) {
      const d = await j(`https://api.bybit.com/v5/market/kline?category=spot&symbol=${s}&interval=1&limit=1000&end=${end}`);
      const l = d && d.result && d.result.list;
      if (!l || !l.length) break;
      out = l.map(k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[5], NaN]).reverse().concat(out); end = +l[l.length - 1][0] - 1;
    }
    return out;
  }
};
const BOOK = {
  async binance(s) {
    const d = await j(`${BN[0]}/api/v3/depth?symbol=${s}&limit=100`), t = await j(`${BN[0]}/api/v3/trades?symbol=${s}&limit=1000`);
    return [{ bids: d.bids, asks: d.asks }, t.map(x => [x.time, +x.price, +x.qty, x.isBuyerMaker ? -1 : 1])];
  },
  async okx(s) {
    const d = await j(`https://www.okx.com/api/v5/market/books?instId=${s}&sz=100`), t = await j(`https://www.okx.com/api/v5/market/trades?instId=${s}&limit=500`);
    return [{ bids: d.data[0].bids, asks: d.data[0].asks }, t.data.map(x => [+x.ts, +x.px, +x.sz, x.side === "buy" ? 1 : -1])];
  },
  async coinbase(s) {
    const d = await j(`https://api.exchange.coinbase.com/products/${s}/book?level=2`), t = await j(`https://api.exchange.coinbase.com/products/${s}/trades?limit=1000`);
    return [{ bids: d.bids, asks: d.asks }, t.map(x => [Date.parse(x.time), +x.price, +x.size, x.side === "buy" ? -1 : 1])];
  },
  async gate(s) {
    const d = await j(`https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${s}&limit=100`), t = await j(`https://api.gateio.ws/api/v4/spot/trades?currency_pair=${s}&limit=500`);
    return [{ bids: d.bids, asks: d.asks }, t.map(x => [+x.create_time_ms, +x.price, +x.amount, x.side === "buy" ? 1 : -1])];
  },
  async mexc(s) {
    const d = await j(`https://api.mexc.com/api/v3/depth?symbol=${s}&limit=100`), t = await j(`https://api.mexc.com/api/v3/trades?symbol=${s}&limit=500`);
    return [{ bids: d.bids, asks: d.asks }, t.map(x => [x.time, +x.price, +x.qty, x.isBuyerMaker ? -1 : 1])];
  }
};
function canonical(coin) { return (((ST.health || {}).canonical) || {})[coin] || null; }
function venuesFor(coin) {
  const sp = ST.srcs.coins[coin], can = canonical(coin);
  const list = (can ? [can] : []).concat(sp.c1, sp.c1_browser_extra || []);
  const seen = new Set();
  const all = list.filter(([v]) => FETCH[v] && !seen.has(v) && seen.add(v));
  const ok = all.filter(([v]) => !(ST.bad[v] > Date.now()));   // skip sources that just failed (blocked / timing out)
  return ok.length ? ok : all;
}
const BLOCKED = /zaman aşımı|HTTP 4(01|03|29|51)|HTTP 5\d\d|Failed to fetch|Load failed|NetworkError|biçimi/;
const span = rows => rows.length ? (rows[rows.length - 1][0] - rows[0][0]) / MIN + 1 : 0;
function merge(a, b, keep) {
  const m = new Map(); for (const r of a) m.set(r[0], r); for (const r of b) if (fin(r[4])) m.set(r[0], r);
  const lim = NOWM();
  const rows = [...m.values()].filter(r => r[0] < lim).sort((x, y) => x[0] - y[0]);
  return rows.slice(-keep);
}
/* need: minutes of history required. Never mixes venues inside one series. */
async function getCandles(coin, need) {
  const keep = Math.max(need, KF.W() + 120);
  let lastErr = "";
  for (const [v, s] of venuesFor(coin)) {
    const key = coin + "|" + v;
    let c = ST.mem[key] || await idbGet(key);
    let rows = (c && c.rows) || [];
    if (c && Date.now() - c.at < 40000 && span(rows) >= need) return Object.assign({ src: v, sym: s }, c, { canonical: isCan(coin, v) });
    try {
      const lastT = rows.length ? rows[rows.length - 1][0] : 0;
      let add;
      if (rows.length && NOWM() - lastT < 240 * MIN && span(rows) >= need - 300) add = await FETCH[v](s, need, lastT + MIN);
      else { add = await FETCH[v](s, need); rows = []; }
      rows = merge(rows, add, keep);
      if (span(rows) < need || NOWM() - rows[rows.length - 1][0] > 10 * MIN) throw new Error(`yetersiz (${Math.round(span(rows))} dk)`);
      c = { at: Date.now(), rows };
      ST.mem[key] = c; idbPut(key, c);
      mark("Mum", v, true);
      return { src: v, sym: s, at: c.at, rows, canonical: isCan(coin, v) };
    } catch (e) { mark("Mum", v, false); lastErr = v + ": " + e.message; if (BLOCKED.test(e.message)) ST.bad[v] = Date.now() + 5 * MIN; }
  }
  throw new Error("mum alınamadı (" + lastErr + ")");
}
const isCan = (coin, v) => { const c = canonical(coin); return c ? c[0] === v : null; };
async function liveSnap(coin, venue) {
  const sp = ST.srcs.coins[coin], all = sp.c1.concat(sp.c1_browser_extra || []);
  const order = [venue, "binance", "okx", "coinbase", "gate", "mexc"].filter((v, i, a) => BOOK[v] && a.indexOf(v) === i);
  for (const v of order) {
    const sym = (all.find(x => x[0] === v) || [])[1];
    if (!sym) continue;
    try { const [b, t] = await BOOK[v](sym); mark("Defter", v, true); return { book: b, trades: t, venue: v }; }
    catch (e) { mark("Defter", v, false); }
  }
  return null;
}

/* ---------------- features ---------------- */
function series(coin) {
  const L = ST.latest || {}, s = (L.series || {})[coin] || {};
  const pair = (a, k) => a ? { ts: a[0], [k]: nz(a[1]) } : null;
  const aux = {};
  for (const [k, v] of Object.entries(Object.assign({}, L.aux5 || {}, s.aux5 || {}))) aux[k] = { ts: v[0], c: nz(v[1]) };
  const dv = {}; for (const [k, v] of Object.entries(L.dvol || {})) dv[k] = { ts: v[0], c: nz(v[1]) };
  const macro = (L.macro && L.macro.length) ? L.macro : (EMB.macro || []);
  return {
    snaps: (s.snaps || []).map(r => { const o = {}; for (const k in r) o[k] = r[k] === null ? NaN : r[k]; return o; }),
    tv: s.tv ? { ts: s.tv[0], buy: nz(s.tv[1]), sell: nz(s.tv[2]) } : null,
    fund: s.fund ? { ts: s.fund[0], rate: nz(s.fund[1]) } : null,
    oi: pair(s.oi, "v"), ls_acct: pair(s.ls_acct, "v"), ls_top: pair(s.ls_top, "v"),
    liq: s.liq ? { ts: s.liq.ts, side: nz(s.liq.side), usd: nz(s.liq.usd), first: s.liq.first } : null,
    aux5: aux, dvol: dv, macro, news: L.news || null
  };
}
async function featuresFor(coin, force) {
  const old = ST.x[coin];
  if (!force && old && old.ok && Date.now() - old.at < 50000) return old;
  const W = KF.W();
  const c = await getCandles(coin, W + 45);
  const lastT = c.rows[c.rows.length - 1][0];
  const reg = KF.regularize(c.rows, null, lastT, ST.cfg.data.ffill_max_min);
  const sl = a => Array.from(a).slice(-W);
  const m = { T: reg.T.slice(-W), O: sl(reg.O), H: sl(reg.H), L: sl(reg.L), C: sl(reg.C), V: sl(reg.V), TB: sl(reg.TB) };
  const cross = {};
  await Promise.all(ST.cfg.coins.map(async cn => {
    try {
      const r = cn === coin ? c : await getCandles(cn, 330);
      const g = KF.regularize(r.rows.filter(x => x[0] <= lastT), lastT - 319 * MIN, lastT, 30);
      cross[cn] = { C: Array.from(g.C) };
    } catch (e) { }
  }));
  const se = series(coin), sp = ST.srcs.coins[coin];
  const ls = await liveSnap(coin, c.src);
  if (ls) {
    const last = se.snaps[se.snaps.length - 1] || {};
    const snap = KF.snapshotMetrics(ls.book, ls.trades, Date.now(), sp.whale_min_usd || 10000, null, null, null);
    snap.ts = Date.now();
    if (last.ts && Date.now() - last.ts < 900000) { snap.fund_live = last.fund_live; snap.mark_idx_bps = last.mark_idx_bps; }
    se.snaps.push(snap);
  }
  const ctx = Object.assign({ coin, coins: ST.cfg.coins, m, cross, tref: Date.now(), bigLiqUsd: sp.big_liq_usd,
    snapMaxAgeMs: ST.cfg.data.snap_max_age_min * MIN }, se);
  const x = KF.compute(ctx);
  const f = { ok: true, at: Date.now(), x, price: m.C[m.C.length - 1], t: lastT + MIN, src: c.src, canonical: c.canonical, C: m.C, book: ls && ls.venue };
  ST.x[coin] = f;
  return f;
}
function models() { return ((ST.models || {}).models) || []; }
function callFor(coin, h, f) {
  const ms = models().filter(m => m.coin === coin && m.h === h);
  const over = {}; for (const [k, v] of Object.entries(((ST.status || {}).models) || {})) if (v.demoted) over[k] = "shadow";
  const cfg = Object.assign({}, ST.cfg, { payout: payout() });
  const psi = ((((ST.drift || {}).coins) || {})[coin] || {}).psi;
  const r = KI.meta(ms, f.x, KF.names(), cfg, psi, over);
  if (r.call !== "PAS" && f.canonical === false) r.warn = `Fiyat kaynağı eğitimdekinden farklı (${f.src}).`;
  if (r.call !== "PAS" && SET.minProb && r.p < SET.minProb) { r.why = `güven ${pct(r.p)} < ayarın ${pct(SET.minProb)}`; r.call = "PAS"; }
  r.nModels = ms.length;
  return r;
}
function sampleText(coin, h) {
  const tr = ((ST.track || {}).meta || {})[`${coin}-${h}`];
  const ms = models().filter(m => m.coin === coin && m.h === h);
  const need = ST.cfg.promotion.min_signals;
  if (!ms.length) {
    const best = ((((ST.report || {}).best) || {})[`${coin}-${h}`] || [])[0];
    const inf = (((ST.report || {}).combos) || {})[`${coin}-${h}`];
    return `Henüz yeterli veri yok (${Math.min(best ? best.n : 0, need)}/${need} sinyal)` + (inf && inf.reason ? ` · ${inf.reason}` : "");
  }
  const live = ms.filter(m => m.status === "live").length;
  return tr && tr.n ? `Canlı kayıt ${tr.k}/${tr.n} (${pct(tr.hit)})` : `${live} canlı, ${ms.length - live} gölge model · canlı kayıt henüz yok`;
}

/* ---------------- Genel ---------------- */
let LABC = null;
const LAB = () => LABC || (LABC = Object.fromEntries(ST.spec.features.map(f => [f.name, f])));
function fv(name, v) {
  const f = LAB()[name]; if (!f || !fin(v)) return "—";
  switch (f.fmt) {
    case "pct": return pct(v, 2); case "pct0": return pct(v, 0);
    case "sign": return v > 0 ? "yukarı" : v < 0 ? "aşağı" : "nötr"; case "flag": return v ? "var" : "yok";
    default: return fmt(v, f.fmt === "n0" ? 0 : f.fmt === "n1" ? 1 : 2);
  }
}
function whyHtml(coin, f, r) {
  const names = KF.names(), L = LAB();
  if (r.models && r.models.length) {
    const all = {};
    for (const id of r.models) {
      const m = models().find(z => z.id === id); if (!m) continue;
      const c = KI.contributions(m, f.x, names); for (const k in c) all[k] = (all[k] || 0) + c[k];
    }
    const top = Object.entries(all).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5);
    const isRule = !Object.values(all).some(v => v !== 1);
    return `<div class="tiny">${isRule ? "Kuralın koşulları şu an sağlanıyor:" : "Çağrıyı en çok iten göstergeler:"}</div>` + top.map(([k, v]) => {
      const dir = isRule ? (r.dir || 1) : (v * (r.dir || 1) > 0 ? (r.dir || 1) : -(r.dir || 1));
      return `<div class="li"><span>${esc(L[k] ? L[k].tr : k)}</span><span class="num ${dir > 0 ? "UP" : "DOWN"}">${fv(k, f.x[names.indexOf(k)])} ${dir > 0 ? "↑" : "↓"}</span></div>`;
    }).join("");
  }
  const fs = ((((ST.fstats || {}).coins) || {})[coin]) || {};
  const head = r.nModels ? "Şu an çağrı yok" : "Model yok";
  const z = [];
  names.forEach((n, i) => {
    const st = fs[n], v = f.x[i], ff = L[n];
    if (!st || !st.q || !fin(v) || n.startsWith("t_") || ["sign", "flag"].includes(ff.fmt)) return;
    const q = st.q, iqr = q[5] - q[3];                        // robust scale: IQR (q25..q75), else q05..q95
    const scale = iqr > 0 ? iqr / 1.349 : (q[7] - q[1]) / 3.29;
    if (!(scale > 1e-9 * Math.max(1, Math.abs(q[4])))) return;  // (almost) constant indicator: nothing to say
    z.push([n, Math.max(-10, Math.min(10, (v - q[4]) / scale)), v]);
  });
  z.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  if (!z.length) {
    const pick = ["ret_15m", "ret_60m", "rsi_5m", "sm_best", "vwap24_dist", "ob_imb10", "x_breadth15"].map(n => [n, f.x[names.indexOf(n)]]).filter(p => fin(p[1]));
    return `<div class="tiny">${head}; tahmin değil, şu anki göstergeler:</div>` + pick.map(([n, v]) => `<div class="li"><span>${esc(L[n].tr)}</span><span class="num">${fv(n, v)}</span></div>`).join("");
  }
  const zs = zz => (Math.abs(zz) >= 10 ? (zz > 0 ? "+10+" : "-10+") : (zz > 0 ? "+" : "") + fmt(zz, 1)) + " σ";
  return `<div class="tiny">${head}; normalden en çok sapan göstergeler (tahmin değil):</div>` +
    z.slice(0, 5).map(([n, zz, v]) => `<div class="li"><span>${esc(L[n].tr)}</span><span class="num">${fv(n, v)} <span class="tiny">${zs(zz)}</span></span></div>`).join("");
}
function spark(C) {
  const a = C.slice(-120).filter(fin); if (a.length < 5) return "";
  const lo = Math.min(...a), hi = Math.max(...a), r = hi - lo || 1;
  const pts = a.map((v, i) => `${(i / (a.length - 1) * 300).toFixed(1)},${(52 - (v - lo) / r * 48).toFixed(1)}`).join(" ");
  const up = a[a.length - 1] >= a[0], col = up ? "#34e3a0" : "#ff5d7a";
  return `<defs><linearGradient id="sg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".35"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>` +
    `<polygon points="0,56 ${pts} 300,56" fill="url(#sg)"/><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
}
const ago = ms => { const m = Math.max(0, Math.round((Date.now() - ms) / MIN)); return m < 90 ? m + " dk" : m < 2880 ? Math.round(m / 60) + " saat" : Math.round(m / 1440) + " gün"; };
function banner() {
  const msgs = [];
  if (!ST.server) msgs.push("Sunucu henüz kurulu değil ya da veri yok: canlı göstergeler çalışır ama tahmin modeli yok (her yer PAS). Kurulum: Ayarlar → Kurulum.");
  else if (ST.latest && Date.now() - ST.latest.t > 30 * MIN) msgs.push(`Sunucu verisi ${ago(ST.latest.t)} eski: GitHub Actions durmuş olabilir (Actions sekmesine bak). Canlı fiyatlar yine çalışıyor.`);
  for (const w of ST.warn) msgs.push(w);
  return msgs.map(m => `<div class="banner">${esc(m)}</div>`).join("");
}
let GEN = 0;
async function renderGenel(force) {
  const my = ++GEN, coin = ST.coin, h = ST.h;
  $("g-banner").innerHTML = banner();
  $("g-title").textContent = `${coin} · ${h >= 60 ? h / 60 + " saat" : h + " dk"}`;
  $("g-call").className = "call PAS pulse"; $("g-call").textContent = "…";
  if (!ST.x[coin]) $("g-sub").textContent = "Canlı veri alınıyor…";
  try {
    const f = await featuresFor(coin, force);
    if (my !== GEN) return;
    const r = callFor(coin, h, f), N = KF.names(), g = k => f.x[N.indexOf(k)];
    $("g-price").textContent = pxf(f.price);
    const c24 = f.C.length > 1441 ? f.C[f.C.length - 1] / f.C[f.C.length - 1441] - 1 : NaN;
    $("g-chg").className = "chg " + (c24 >= 0 ? "UP" : "DOWN"); $("g-chg").textContent = fin(c24) ? (c24 >= 0 ? "+" : "") + pct(c24, 2) + " (24 sa)" : "";
    $("g-spark").innerHTML = spark(f.C);
    $("g-call").className = "call " + r.call; $("g-call").textContent = r.call === "UP" ? "YUKARI" : r.call === "DOWN" ? "AŞAĞI" : "PAS";
    $("g-sub").innerHTML = (r.call === "PAS" ? `<b>PAS</b> — ${esc(r.why)}.` : `Olasılık <b>${pct(r.p)}</b> (görünmeyen veride ölçüldü) · beklenen değer ${r.ev >= 0 ? "+" : ""}${fmt(r.ev, 2)} birim · ${r.agree} model aynı yönde, ${r.disagree} karşı${r.drift ? " · veri kayması: güven düşürüldü" : ""}.`)
      + (r.warn ? `<br><span style="color:var(--warn)">${esc(r.warn)}</span>` : "")
      + `<br><span class="tiny">${esc(sampleText(coin, h))} · kaynak ${f.src}${f.canonical === false ? " (eğitim kaynağı değil)" : ""} · son mum ${hhmm(f.t - MIN)}${r.shadow_fired ? ` · gölgede ${r.shadow_fired} model sinyal verdi (gösterilmez)` : ""}</span>`;
    logLocal(coin, h, r, f);
    $("g-why").innerHTML = whyHtml(coin, f, r);
    const b = KF.breakout(f.C), ratio = fin(b.best) ? Math.min(Math.abs(b.best) / 2.5, 1) : 0, up = b.best > 0;
    $("g-bar").style.width = Math.max(2, ratio * 100) + "%";
    $("g-bar").style.background = ratio >= 1 ? (up ? "var(--dn)" : "var(--up)") : ratio >= .7 ? "var(--warn)" : "linear-gradient(90deg,#6f7cff,#4fd1ff)";
    const fire = Math.abs(b.best) >= 2.5 && ((b.best < 0 && b.rsi < 15) || (b.best > 0 && b.rsi > 85));
    const sm = (((ST.track || {}).sharp) || {})["sharp_rev:" + coin], bt = (((((ST.report || {}).extras) || {}).sharp_backtest || {})[coin] || {})["30"];
    $("g-brk").innerHTML = `Eşiğin <b>%${Math.round(ratio * 100)}</b>'i · ${fmt(Math.abs(b.best), 1)}σ ${up ? "yukarı" : "aşağı"} · RSI ${fmt(b.rsi, 0)}`
      + (fire ? `<div class="chip ${b.best < 0 ? "ok" : "no"}">Bot kuralı sağlandı: 30 dk ${b.best < 0 ? "LONG" : "SHORT"}</div>` : "")
      + `<div class="tiny">Kural kaydı: geçmiş test ${bt && bt.n ? `${bt.k}/${bt.n} (${pct(bt.hit)})` : "—"} · canlı ${sm && sm.n ? `${sm.k}/${sm.n} (${pct(sm.hit)})` : "henüz yok"}</div>`;
    const rows = [["Defter dengesizliği (10 kademe)", fv("ob_imb10", g("ob_imb10"))], ["Agresif alış payı", fv("tf_buy_share", g("tf_buy_share"))],
      ["Fonlama (anlık)", fin(g("fund_live")) ? fv("fund_live", g("fund_live")) + " bp" : (fin(g("fund_last")) ? fv("fund_last", g("fund_last")) + " bp (son)" : "—")],
      ["Açık pozisyon 1 saat", fv("oi_chg60", g("oi_chg60"))], ["Likidasyon 15 dk long / short", `${fv("liq_long15", g("liq_long15"))} / ${fv("liq_short15", g("liq_short15"))}`],
      ["Riskli / makro haber (30 dk)", `${fv("news_risk30", g("news_risk30"))} / ${fv("news_macro30", g("news_macro30"))}`],
      ["Makro olay (FOMC/CPI/NFP)", fin(g("t_macro_to")) && g("t_macro_to") < 1440 ? fmt(g("t_macro_to") / 60, 1) + " sa sonra" : "24 sa içinde yok"],
      ["Oynaklık oranı (1 sa / 24 sa)", fv("rv_ratio", g("rv_ratio"))], ["Yükselen coin oranı (15 dk)", fv("x_breadth15", g("x_breadth15"))]];
    $("g-mkt").innerHTML = rows.map(([a, v]) => `<div class="li"><span>${a}</span><span class="num">${v}</span></div>`).join("");
    const ew = (((ST.ew || {}).coins) || {})[coin];
    if (ew && ew.ok && ew.model) {
      const p = KI.predict(ew.model, f.x, N), t5 = ew.table[1];
      $("g-ew").innerHTML = `15 dk içinde ≥2,5σ hareket başlama olasılığı <b>${pct(p)}</b> (taban oran ${pct(ew.base_rate)}). Geçmişte en yüksek %5 skorda isabet ${pct(t5.precision)}, olayların ${pct(t5.recall, 0)}'i yakalandı. Yön söylemez.`;
    } else $("g-ew").textContent = ST.server ? "Bu coin için erken uyarı modeli henüz yok." : "Sunucu kurulunca gelir.";
  } catch (e) {
    if (my !== GEN) return;
    $("g-call").className = "call PAS"; $("g-call").textContent = "—";
    $("g-sub").innerHTML = `Veri alınamadı: ${esc(e.message)}.<br><span class="tiny">VPN konumunu değiştirip Yenile'ye bas. Ayarlar → Kaynakları test et hangi borsanın açık olduğunu gösterir.</span>`;
  }
  renderSources();
}
function renderSources() {
  const chips = Object.entries(ST.src).map(([k, ok]) => `<span class="chip ${ok ? "ok" : "no"}">${ok ? "✓" : "✗"} ${esc(k)}</span>`).join("");
  const L = ST.latest;
  const srv = L ? `<div style="margin-top:6px">Sunucu: son toplama ${ago(L.t)} önce${Object.keys(L.errors || {}).length ? ` · ${Object.keys(L.errors).length} kaynakta hata` : ""}</div>` : `<div style="margin-top:6px">Sunucu verisi yok.</div>`;
  const can = (ST.health || {}).canonical;
  $("g-src").innerHTML = (chips || "Henüz istek yok.") + srv + (can ? `<div>Eğitim fiyat kaynakları: ${Object.entries(can).map(([c, v]) => c + "→" + v[0]).join(", ")}</div>` : "");
}

/* ---------------- Event Futures ---------------- */
let EFN = 0;
async function renderEF() {
  const my = ++EFN;
  const H = ST.cfg.event_horizons_min.filter(h => SET.hz[h] !== false), coins = ST.cfg.coins.filter(c => SET.coins[c] !== false);
  const be = KI.breakeven(payout());
  $("e-banner").innerHTML = banner();
  $("e-note").innerHTML = `Ödeme %${Math.round(payout() * 100)} → başa baş isabet <b>${pct(be)}</b>. Sadece görünmeyen veride bu eşiği güvenle geçmiş modeller çağrı verir; gerisi <b>PAS</b>. Hücrede: olasılık · beklenen değer (birim). ${SET.mode === "rolling" ? "Süre giriş anından sayılır." : "Pencereler saate hizalı (:00, :10, :30…)."}`;
  $("e-grid").innerHTML = `<div></div>` + H.map(h => `<div class="tiny" style="text-align:center">${h} dk</div>`).join("") +
    coins.map(c => `<b>${c}</b>` + H.map(h => `<div class="cell" id="ef-${c}-${h}"><span class="tiny pulse">…</span></div>`).join("")).join("");
  const alerts = [];
  await Promise.all(coins.map(async c => {
    let f;
    try { f = await featuresFor(c); } catch (e) { f = { ok: false, why: e.message }; }
    if (my !== EFN) return;
    for (const h of H) {
      const el = $(`ef-${c}-${h}`); if (!el) continue;
      if (!f.ok) { el.innerHTML = `<b class="PAS">PAS</b><span class="tiny">veri yok</span>`; continue; }
      const r = callFor(c, h, f);
      const lbl = r.call === "UP" ? "YUKARI" : r.call === "DOWN" ? "AŞAĞI" : "PAS";
      const short = r.call === "PAS" ? (r.nModels ? "sinyal yok" : "model yok") : `${pct(r.p, 0)} · ${r.ev >= 0 ? "+" : ""}${fmt(r.ev, 2)}`;
      el.innerHTML = `<b class="${r.call}">${lbl}</b><span class="tiny num">${short}</span>`;
      if (r.call !== "PAS") { logLocal(c, h, r, f); if (r.p >= (ST.cfg.alerts.min_probability || 0.62)) alerts.push(`Yüksek olasılıklı kurulum: ${c} ${h} dk ${lbl} ${pct(r.p)}`); }
    }
    if (f.ok) {
      const b = KF.breakout(f.C);
      if (Math.abs(b.best) >= 2.5 && ((b.best < 0 && b.rsi < 15) || (b.best > 0 && b.rsi > 85))) alerts.push(`Sert hareket tersine dönüş kuralı: ${c} 30 dk ${b.best < 0 ? "LONG" : "SHORT"} (${fmt(b.best, 1)}σ, RSI ${fmt(b.rsi, 0)})`);
    }
  }));
  if (my !== EFN) return;
  $("e-alerts").innerHTML = (alerts.length ? alerts.map(a => `<div class="li"><span>${esc(a)}</span></div>`).join("") : "Şu an kurulum yok.")
    + `<div class="tiny" style="margin-top:6px">Telegram bildirimi config.json'dan açılırsa GitHub Actions gönderir; 5–15 dk gecikebilir.</div>`;
  const tm = (ST.track || {}).meta || {};
  const rows = Object.entries(tm).filter(([k]) => H.includes(+k.split("-")[1]) && tm[k].n);
  $("e-track").innerHTML = rows.length ? rows.map(([k, s]) => `<div class="li"><span>${k.replace("-", " ")} dk</span><span class="num">${s.k}/${s.n} · ${pct(s.hit)} <span class="tiny">[${pct(s.lo, 0)}–${pct(s.hi, 0)}]</span> · <span class="${s.pnl >= 0 ? "UP" : "DOWN"}">${s.pnl >= 0 ? "+" : ""}${fmt(s.pnl, 1)}</span></span></div>`).join("")
    + `<div class="tiny">Kâr birim cinsinden: doğru +${fmt(payout(), 2)}, yanlış −1.</div>`
    : `<div class="small">Henüz canlı çağrı yok. Bir model önce walk-forward + çoklu test + hold-out + ${ST.cfg.promotion.shadow_min_days} gün gölge testini geçmeli.</div>`;
  const cal = ((ST.cal || {}).meta || []).filter(b => b.n);
  $("e-cal").innerHTML = cal.length ? cal.map(b => `<div class="cal"><span>~${pct(b.p, 0)}</span><div class="bar"><i style="width:${Math.round(100 * (b.hit || 0))}%;background:${(b.hit || 0) >= b.p ? "var(--up)" : "var(--dn)"}"></i></div><span class="num">${pct(b.hit, 0)} (${b.n})</span></div>`).join("")
    : "Kalibrasyon için canlı çağrı birikmesi gerekiyor.";
}
function tickClock() {
  const now = Date.now();
  $("g-time").textContent = new Date().toLocaleTimeString("tr-TR");
  if (!ST.cfg) return;
  const H = ST.cfg.event_horizons_min;
  $("e-clock").innerHTML = SET.mode === "rolling"
    ? "Şimdi girersen kapanış: " + H.map(h => `<b>${h} dk</b> ${hhmm(now + h * MIN)}`).join(" · ")
    : "Sonraki pencere: " + H.map(h => { const ms = h * MIN, open = Math.ceil(now / ms) * ms, left = open - now;
        return `<b>${h} dk</b> ${hhmm(open)} (${Math.floor(left / MIN)}:${String(Math.floor(left / 1000) % 60).padStart(2, "0")})`; }).join(" · ");
}

/* ---------------- Kayıt ---------------- */
function getLog() { try { return JSON.parse(localStorage.getItem("kk_log") || "[]"); } catch (e) { return []; } }
function logLocal(coin, h, r, f) {
  if (r.call === "PAS") return;
  const L = getLog(), id = `${coin}-${h}-${Math.floor(f.t / MIN)}`;
  if (L.some(x => x.id === id)) return;
  L.push({ id, coin, h, call: r.call, p: r.p, price: f.price, t: f.t, src: f.src });
  try { localStorage.setItem("kk_log", JSON.stringify(L.slice(-300))); } catch (e) { }
}
async function resolveLocal() {
  const L = getLog();
  for (const x of L) {
    if (x.hit !== undefined || Date.now() < x.t + x.h * MIN + MIN) continue;
    const c = ST.mem[x.coin + "|" + x.src] || await idbGet(x.coin + "|" + x.src);
    const row = c && c.rows.find(r => r[0] === x.t + x.h * MIN - MIN);
    if (row) x.hit = row[4] === x.price ? null : ((row[4] > x.price) === (x.call === "UP"));
    else if (Date.now() - x.t > 3 * 86400000) x.hit = "?";
  }
  try { localStorage.setItem("kk_log", JSON.stringify(L)); } catch (e) { }
  return L;
}
const res = h => h === undefined ? "bekliyor" : h === "?" ? "veri yok" : h === null ? "berabere" : h ? "doğru" : "yanlış";
const resC = h => h === true ? "UP" : h === false ? "DOWN" : "PAS";
async function renderLog() {
  const rec = ((ST.track || {}).recent || []).slice().reverse().slice(0, 40);
  $("l-recent").innerHTML = rec.length ? rec.map(r => `<div class="li"><span>${hhmm(r.t)} ${r.coin} ${r.h} dk ${r.dir > 0 ? "↑" : "↓"} <span class="tiny">${esc(r.status)}</span></span><span class="${resC(r.hit)}">${res(r.hit)}</span></div>`).join("")
    : "Sunucuda henüz sonuçlanan çağrı yok.";
  const L = (await resolveLocal()).slice().reverse().slice(0, 40);
  const done = L.filter(x => x.hit === true || x.hit === false), k = done.filter(x => x.hit).length;
  $("l-local").innerHTML = (done.length ? `<div class="tiny">Sonuçlanan ${done.length} çağrıda ${k} doğru (${pct(k / done.length)}).</div>` : "")
    + (L.length ? L.map(x => `<div class="li"><span>${hhmm(x.t)} ${x.coin} ${x.h} dk ${x.call === "UP" ? "YUKARI" : "AŞAĞI"} ${pct(x.p, 0)}</span><span class="${resC(x.hit)}">${res(x.hit)}</span></div>`).join("") : "Bu telefonda henüz çağrı gösterilmedi.");
  const md = ST.rapor || "Günlük rapor ilk eğitimden sonra burada görünür.";
  const inl = t => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/_(.+?)_/g, "<i>$1</i>");
  $("l-report").innerHTML = md.split("\n").map(l => l.startsWith("# ") ? `<h1>${inl(l.slice(2))}</h1>` : l.startsWith("## ") ? `<h2>${inl(l.slice(3))}</h2>`
    : /^\s*-\s/.test(l) ? `<li>${inl(l.replace(/^\s*-\s/, ""))}</li>` : l.trim() ? `<p>${inl(l)}</p>` : "").join("");
}

/* ---------------- Ayarlar ---------------- */
function renderSet() {
  const be = KI.breakeven(payout());
  $("s-form").innerHTML = `<div class="lbl">Uygulama</div>
  <div class="li"><span>Ödeme oranı (%)</span><input id="s-pay" type="number" inputmode="numeric" min="50" max="100" value="${Math.round(payout() * 100)}" style="width:90px"></div>
  <div class="li"><span>Başa baş isabet</span><b class="num">${pct(be)}</b></div>
  <div class="li"><span>En düşük güven (%, 0 = kapalı)</span><input id="s-min" type="number" inputmode="numeric" min="0" max="90" value="${Math.round(SET.minProb * 100)}" style="width:90px"></div>
  <div class="li"><span>Event Futures penceresi</span><select id="s-mode"><option value="rolling"${SET.mode === "rolling" ? " selected" : ""}>Giriş anından</option><option value="aligned"${SET.mode === "aligned" ? " selected" : ""}>Saate hizalı</option></select></div>
  <div class="li"><span>Cam yoğunluğu</span><input id="s-blur" type="range" min="8" max="40" value="${SET.blur}"></div>
  <div class="lbl" style="margin-top:12px">Coinler</div><div class="pills">${ST.cfg.coins.map(c => `<button class="pill ${SET.coins[c] !== false ? "on" : ""}" data-c="${c}">${c}</button>`).join("")}</div>
  <div class="lbl">Event Futures süreleri</div><div class="pills">${ST.cfg.event_horizons_min.map(h => `<button class="pill ${SET.hz[h] !== false ? "on" : ""}" data-hz="${h}">${h} dk</button>`).join("")}</div>
  <div class="row" style="margin-top:6px"><span class="tiny">Ayarlar bu telefonda saklanır.</span><button class="btn" id="s-clear">Önbelleği temizle</button></div>`;
  $("s-pay").onchange = e => { const v = +e.target.value; if (v >= 50 && v <= 100) { SET.payout = v / 100; saveSet(); } renderSet(); };
  $("s-min").onchange = e => { SET.minProb = Math.min(0.9, Math.max(0, (+e.target.value || 0) / 100)); saveSet(); };
  $("s-mode").onchange = e => { SET.mode = e.target.value; saveSet(); tickClock(); };
  $("s-blur").oninput = e => { SET.blur = +e.target.value; document.documentElement.style.setProperty("--blur", SET.blur + "px"); saveSet(); };
  $("s-clear").onclick = async () => { haptic(); ST.mem = {}; ST.x = {}; await idbClear(); $("s-clear").textContent = "Temizlendi"; };
  document.querySelectorAll("[data-c]").forEach(b => b.onclick = () => { haptic(); SET.coins[b.dataset.c] = SET.coins[b.dataset.c] === false; saveSet(); renderSet(); pills(); });
  document.querySelectorAll("[data-hz]").forEach(b => b.onclick = () => { haptic(); SET.hz[b.dataset.hz] = SET.hz[b.dataset.hz] === false; saveSet(); renderSet(); });
  $("s-install").innerHTML = ST.server ? "Sunucu çalışıyor: veriler her ~5 dk, eğitim her gün 02:17 UTC." :
    `1) GitHub'da <code>.github/workflows</code> klasörüne <b>kakacan.yml</b> yükle. 2) Repo ana sayfasına <b>kakacan_paket.zip</b> yükle. Gerisi otomatik (30–60 dk). Bu site dosyası paketin içinde de var.`;
}
async function probePhone() {
  const out = [], sp = ST.srcs.coins.BTC, el = $("s-probe-out");
  el.innerHTML = `<span class="tiny pulse">test ediliyor…</span>`;
  const add = (ok, t) => { out.push(`<span class="chip ${ok ? "ok" : "no"}">${ok ? "✓" : "✗"} ${t}</span>`); el.innerHTML = out.join(""); };
  for (const [v, s] of sp.c1.concat(sp.c1_browser_extra || [])) {
    if (!FETCH[v]) continue;
    const t0 = performance.now();
    try { const r = await FETCH[v](s, 10); add(r.length > 0, `${v} ${Math.round(performance.now() - t0)} ms`); }
    catch (e) { add(false, `${v} (${esc(e.message)})`); }
  }
  for (const [n, u] of [["sunucu verisi", RAW + "live/latest.json"], ["Deribit", "https://www.deribit.com/api/v2/public/get_index_price?index_name=btc_usd"],
    ["haber", "https://min-api.cryptocompare.com/data/v2/news/?lang=EN"], ["Hyperliquid", null]]) {
    try { if (u) await j(u); else await FETCH.hyperliquid("BTC", 5); add(true, n); } catch (e) { add(false, n); }
  }
  el.innerHTML = out.join("") + `<div style="margin-top:6px">✗ olanlar VPN ülkesi ya da tarayıcı izni (CORS) yüzünden kapalı olabilir; uygulama otomatik sıradakine geçer.</div>`;
}

/* ---------------- boot ---------------- */
async function loadAll() {
  // Actions commits do not trigger a Pages rebuild, so read trained files from the repo first, Pages second
  const own = async (p, d) => { for (const b of [RAWM, ""]) { try { return await j(b + p + "?v=" + Math.floor(Date.now() / MIN), 10000); } catch (e) { } } return d; };
  const raw = async (p, d) => { try { const r = await j(RAW + p + "?v=" + Math.floor(Date.now() / MIN), 10000); mark("Sunucu", p.replace("live/", ""), true); return r; } catch (e) { mark("Sunucu", p.replace("live/", ""), false); return d; } };
  const [cfgSrv, models, fstats, ew, report, health, drift, cal, latest, track, status] = await Promise.all([
    own("config.json", null), own("models/live.json", null), own("models/feature_stats.json", null), own("models/early_warning.json", null),
    own("stats/report.json", null), own("stats/source_health.json", null), own("stats/drift.json", null), own("stats/calibration.json", null),
    raw("live/latest.json", null), raw("live/track.json", null), raw("live/status.json", null)]);
  ST.cfg = Object.assign({}, EMB.config, cfgSrv || {});
  ST.warn = [];
  if (models && models.names && JSON.stringify(models.names) !== JSON.stringify(KF.names())) {
    ST.warn.push("Sunucudaki modeller bu site sürümünün göstergeleriyle uyuşmuyor; modeller kullanılmıyor. Paketi güncelle.");
    ST.models = { models: [] };
  } else ST.models = models || { models: [] };
  Object.assign(ST, { fstats, ew, report, health, drift, cal, latest, track, status });
  ST.server = !!(models || latest);
  ST.rapor = null;
  for (const b of [RAWM, ""]) { try { const r = await fetch(b + "stats/rapor.md?v=" + Math.floor(Date.now() / MIN), { cache: "no-store" }); if (r.ok) { ST.rapor = await r.text(); break; } } catch (e) { } }
}
function pills() {
  const coins = ST.cfg.coins.filter(c => SET.coins[c] !== false);
  if (!coins.includes(ST.coin)) ST.coin = coins[0] || "BTC";
  $("g-coins").innerHTML = coins.map(c => `<button class="pill ${c === ST.coin ? "on" : ""}" data-coin="${c}">${c}</button>`).join("");
  $("g-h").innerHTML = ST.cfg.horizons_min.map(h => `<button class="pill ${h === ST.h ? "on" : ""}" data-h="${h}">${h >= 60 ? h / 60 + " sa" : h + " dk"}</button>`).join("");
  document.querySelectorAll("[data-coin]").forEach(b => b.onclick = () => { haptic(); ST.coin = b.dataset.coin; pills(); renderGenel(); });
  document.querySelectorAll("[data-h]").forEach(b => b.onclick = () => { haptic(); ST.h = +b.dataset.h; pills(); renderGenel(); });
}
let PAGE = "genel";
function show(p) {
  PAGE = p;
  document.querySelectorAll(".page").forEach(s => s.classList.toggle("on", s.id === "p-" + p));
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.p === p));
  window.scrollTo(0, 0);
  ({ genel: renderGenel, ef: renderEF, log: renderLog, set: renderSet })[p]();
}
document.querySelectorAll(".tab").forEach(t => t.onclick = () => { haptic(); show(t.dataset.p); });
$("g-refresh").onclick = () => { haptic(); for (const k in ST.mem) ST.mem[k].at = 0; renderGenel(true); };
$("s-probe").onclick = () => { haptic(); probePhone(); };
(async () => {
  document.documentElement.style.setProperty("--blur", SET.blur + "px");
  ST.spec = EMB.features; ST.srcs = EMB.sources; ST.cfg = EMB.config;
  KF.init(ST.spec);
  try { await loadAll(); } catch (e) { ST.cfg = EMB.config; }
  pills(); show("genel"); tickClock(); setInterval(tickClock, 1000);
  setInterval(async () => { if (document.hidden) return; await loadAll(); if (PAGE === "genel" || PAGE === "ef") show(PAGE); }, 90000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && (PAGE === "genel" || PAGE === "ef")) show(PAGE); });
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    fetch("sw.js", { method: "HEAD" }).then(r => { if (r.ok) navigator.serviceWorker.register("sw.js"); }).catch(() => { });
  }
})();
