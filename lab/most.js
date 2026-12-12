// MOST (4 saatlik) yukarı yöndeyken 15 dakikalık RSI 30'un altına inince long.
// MOST burada kendi kodumuzla, yayımlanmış tanımından yazıldı: hareketli ortalama (EMA ya da VAR/VIDYA) ve onun %p altında/üstünde
// izleyen stop; ortalama stopu yukarı keserse yön yukarı, aşağı keserse aşağı. Ayarlar: uzunluk 3, yüzde 2 (yaygın MOST(3,2)); doğrulanmalı.
// Giriş: (A) RSI(14) 30'un altına indiği mumun kapanışında, (B) RSI 30'un üstüne geri döndüğünde; ikisi de sonraki açılışta piyasa emri.
// Çıkış: (v3) hedef 3 ATR + 4s MOST aşağı dönünce; (M) yalnızca 4s MOST aşağı dönünce. Yalnızca long.
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');
const TA = require('./ta');

const M = 60000, H = 3600000, H4 = 4 * H, DAY = C.DAY;
const MAS = [{ id: 'EMA', len: 3, pct: 2 }, { id: 'VAR', len: 3, pct: 2 }];
const ENTRIES = ['RSI 30 altına iniş', 'RSI 30 üstüne geri dönüş'];
const EXITS = ['kâr: v3 (3 ATR + MOST dönüşü)', 'çıkış: yalnızca MOST dönüşü'];
const FEE_T = 0.0005 + 0.0003, FEE_M = 0.0002, WARM = 60 * DAY, MAXB = 960;
const VARIANTS = []; MAS.forEach(m => ENTRIES.forEach(e => EXITS.forEach(x => VARIANTS.push(`15m · MOST 4s ${m.id}(${m.len}, %${m.pct}) yukarı · ${e} · ${x}`))));
const vIndex = (m, e, x) => (m * ENTRIES.length + e) * EXITS.length + x;

function aggregate(d, ms) {
  const o = { t: [], o: [], h: [], l: [], c: [], v: [], q: [] };
  for (let i = 0; i < d.t.length; i++) {
    const k = d.t[i] - (d.t[i] % ms), n = o.t.length;
    if (!n || o.t[n - 1] !== k) { o.t.push(k); o.o.push(d.o[i]); o.h.push(d.h[i]); o.l.push(d.l[i]); o.c.push(d.c[i]); o.v.push(d.v[i]); o.q.push(d.q[i] || 0); }
    else { o.h[n - 1] = Math.max(o.h[n - 1], d.h[i]); o.l[n - 1] = Math.min(o.l[n - 1], d.l[i]); o.c[n - 1] = d.c[i]; o.v[n - 1] += d.v[i]; o.q[n - 1] += d.q[i] || 0; }
  }
  for (const k of Object.keys(o)) o[k] = Float64Array.from(o[k]); return o;
}
function alignHTF(d, ms, h, hms) { const N = d.t.length, o = new Int32Array(N).fill(-1); let k = -1; for (let i = 0; i < N; i++) { const closeT = d.t[i] + ms; while (k + 1 < h.t.length && h.t[k + 1] + hms <= closeT) k++; o[i] = k; } return o; }
// VAR (VIDYA): alfa = 2/(n+1), etkin alfa = alfa x |CMO(9)|
function vidya(x, n) {
  const N = x.length, o = new Float64Array(N), a = 2 / (n + 1);
  for (let i = 0; i < N; i++) {
    let up = 0, dn = 0; for (let j = Math.max(1, i - 8); j <= i; j++) { const d = x[j] - x[j - 1]; if (d > 0) up += d; else dn -= d; }
    const cmo = up + dn > 0 ? Math.abs((up - dn) / (up + dn)) : 0, prev = i ? o[i - 1] : x[0]; // başlangıç: ilk fiyat (ısınma süresinde fark kapanır)
    o[i] = a * cmo * x[i] + (1 - a * cmo) * prev;
  }
  return o;
}
// MOST yönü: 1 yukarı, -1 aşağı
function mostDir(c, ma, len, pct) {
  const N = c.length, mv = ma === 'EMA' ? TA.ema(c, len) : vidya(c, len), dir = new Int8Array(N), p = pct / 100;
  let ls = NaN, ss = NaN, d = 1;
  for (let i = 0; i < N; i++) {
    const m = mv[i]; if (!(m === m)) { dir[i] = 0; continue; }
    const lsPrev = ls === ls ? ls : m * (1 - p), ssPrev = ss === ss ? ss : m * (1 + p);
    ls = m * (1 - p); if (m > lsPrev) ls = Math.max(ls, lsPrev);
    ss = m * (1 + p); if (m < ssPrev) ss = Math.min(ss, ssPrev);
    if (d === -1 && m > ssPrev) d = 1; else if (d === 1 && m < lsPrev) d = -1;
    dir[i] = d;
  }
  return dir;
}

module.exports = async function most(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const T = { coin: [], v: [], side: [], rsn: [], et: [], xt: [], ret: [], mae: [], atrp: [], vol: [], age: [] };
  const coins = [], skipped = [];
  await C.pool(syms, 2, async sym => {
    try {
      const d = await C.klines(sym, '15m', plan.start - WARM, plan.end);
      if (d.c.length < 96 * 40) { skipped.push(sym + ': veri az'); return; }
      const F = await C.funding(sym, plan.start - DAY, plan.end).catch(() => ({ t: [], r: [] }));
      { const o = F.t.map((t, n) => [t, F.r[n]]).sort((x, y) => x[0] - y[0]); F.t = o.map(x => x[0]); F.r = o.map(x => x[1]); }
      const fp = new Float64Array(F.t.length + 1); for (let n = 0; n < F.t.length; n++) fp[n + 1] = fp[n] + F.r[n];
      const ub = x => { let lo = 0, hi = F.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (F.t[m] <= x) lo = m + 1; else hi = m; } return lo; };
      const fundSum = (a, b) => fp[ub(b)] - fp[ub(a)];
      const N = d.c.length, d4 = aggregate(d, H4), ri = alignHTF(d, 15 * M, d4, H4);
      const rsi = TA.rsi(d.c, 14), atr = TA.atr(d, 14);
      const W = 30 * 96, pq = new Float64Array(N + 1); for (let j = 0; j < N; j++) pq[j + 1] = pq[j] + (d.q[j] || 0);
      const volAt = j => { const a = Math.max(0, j - W + 1); return (pq[j + 1] - pq[a]) / ((j + 1 - a) / 96); };
      const ci = coins.length, first = d.t[0]; let nT = 0;
      for (let mi = 0; mi < MAS.length; mi++) {
        const md = mostDir(d4.c, MAS[mi].id, MAS[mi].len, MAS[mi].pct);
        const dirAt = i => { const k = ri[i]; return k >= 0 ? md[k] : 0; };
        for (let e = 0; e < ENTRIES.length; e++) for (let x = 0; x < EXITS.length; x++) {
          const v = vIndex(mi, e, x);
          let pos = 0, ep = 0, et = 0, ei = 0, tp = NaN, mae = 0, sig = 0, pend = false, pendSig = 0, pendExit = false;
          const book = (px, feeX, rsn, tEx) => {
            let r = (px - ep) / ep - FEE_T - feeX; r -= fundSum(et, tEx);
            if (et >= plan.start) { T.coin.push(ci); T.v.push(v); T.side.push(1); T.rsn.push(rsn); T.et.push(Math.round(et / M)); T.xt.push(Math.round(tEx / M)); T.ret.push(Math.max(-1, r)); T.mae.push(mae); T.atrp.push(atr[sig] / d.c[sig]); T.vol.push(volAt(sig)); T.age.push((et - first) / DAY); nT++; }
            pos = 0; tp = NaN;
          };
          for (let i = 101; i < N; i++) {
            const O = d.o[i], Hh = d.h[i], Ll = d.l[i];
            if (d.t[i] - d.t[i - 1] > 3 * 15 * M) { if (pos) book(d.c[i - 1], FEE_T, 3, d.t[i - 1] + 15 * M); pend = false; pendExit = false; continue; }
            if (pendExit && pos) book(O, FEE_T, 1, d.t[i]);
            pendExit = false;
            if (pend && !pos) { pos = 1; ep = O; et = d.t[i]; ei = i; sig = pendSig; mae = 0; tp = x === 0 && atr[sig] === atr[sig] ? O + 3 * atr[sig] : NaN; }
            pend = false;
            if (pos) {
              const adv = (ep - Ll) / ep; if (adv > mae) mae = adv;
              if (tp === tp && Hh >= tp) book(O >= tp ? O : tp, O >= tp ? FEE_T : FEE_M, 0, d.t[i]);
            }
            const dir = dirAt(i);
            if (pos && (dir === -1 || i - ei >= MAXB)) pendExit = true;
            if (!pos && dir === 1 && rsi[i] === rsi[i] && rsi[i - 1] === rsi[i - 1]) {
              const trig = e === 0 ? (rsi[i] < 30 && rsi[i - 1] >= 30) : (rsi[i] >= 30 && rsi[i - 1] < 30);
              if (trig) { pend = true; pendSig = i; }
            }
          }
          if (pos) book(d.c[N - 1], FEE_T, 4, d.t[N - 1] + 15 * M);
        }
      }
      coins.push({ sym, n: nT });
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
  });
  const cols = { coin: Uint32Array.from(T.coin), v: Uint8Array.from(T.v), side: Int8Array.from(T.side), rsn: Uint8Array.from(T.rsn), et: Uint32Array.from(T.et), xt: Uint32Array.from(T.xt), ret: Float32Array.from(T.ret), mae: Float32Array.from(T.mae), atrp: Float32Array.from(T.atrp), vol: Float32Array.from(T.vol), age: Float32Array.from(T.age) };
  const meta = [], bufs = []; let off = 0;
  for (const [k, a] of Object.entries(cols)) { const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength); meta.push({ name: k, type: a.constructor.name, off, len: a.length }); bufs.push(b); off += b.length; }
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, kind: 'trades', n: T.ret.length, meta, coins: coins.map(c => c.sym), variants: VARIANTS, reasons: ['Hedef', 'MOST dönüşü/süre', '', 'Veri kopukluğu', 'Dönem sonu'], skipped, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${T.ret.length} işlem, ${Math.round((Date.now() - t0) / 1000)} sn`);
};
module.exports.VARIANTS = VARIANTS;
module.exports.mostDir = mostDir;
