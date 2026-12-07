// Özellik çıkarma: v3'ün her işlemi için, sinyal mumunun kapanışında BİLİNEN ek bilgileri hesaplar
// (fiyat, hacim, alıcı/satıcı akışı, BTC, 1s ve günlük trend, funding, açık pozisyon, long/short oranları).
// Amaç: büyük zararla biten işlemleri önceden ayırt eden işaretleri bulmak.
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');
const LAB = require('../engine.js');

const MIN = 60000, DAY = 86400000, H = 3600000;

async function metrics(sym, from, to) {
  const days = []; for (let d = Math.floor(from / DAY) * DAY; d < to; d += DAY) days.push(d);
  const res = await C.pool(days, 12, d => C.get(`${C.ARCH}/data/futures/um/daily/metrics/${sym}/${sym}-metrics-${C.ymd(d)}.zip`).catch(() => null));
  const M = { t: [], oi: [], oiv: [], ttc: [], tts: [], glr: [], tkr: [] };
  for (const z of res) {
    if (!z) continue;
    let txt; try { txt = C.unzipFirst(z).toString('latin1'); } catch (e) { continue; }
    for (const line of txt.split('\n')) {
      const c0 = line.charCodeAt(0); if (!(c0 >= 48 && c0 <= 57)) continue;
      const f = line.split(',');
      let t = /^\d+$/.test(f[0]) ? +f[0] : Date.parse(f[0].replace(' ', 'T') + 'Z');
      if (t > 1e14) t = Math.floor(t / 1000);
      if (!isFinite(t)) continue;
      M.t.push(t); M.oi.push(+f[2]); M.oiv.push(+f[3]); M.ttc.push(+f[4]); M.tts.push(+f[5]); M.glr.push(+f[6]); M.tkr.push(+f[7]);
    }
  }
  const idx = M.t.map((_, i) => i).sort((a, b) => M.t[a] - M.t[b]);
  for (const k of Object.keys(M)) M[k] = Float64Array.from(idx.map(i => M[k][i]));
  return M;
}
// t anında (veya öncesinde) yayınlanmış son kaydın indeksi
function lastBefore(ts, t) { let lo = 0, hi = ts.length - 1, r = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (ts[m] <= t) { r = m; lo = m + 1; } else hi = m - 1; } return r; }
function aggregate(m1, ms) {
  const o = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (let i = 0; i < m1.t.length; i++) {
    const k = m1.t[i] - (m1.t[i] % ms), n = o.t.length;
    if (!n || o.t[n - 1] !== k) { o.t.push(k); o.o.push(m1.o[i]); o.h.push(m1.h[i]); o.l.push(m1.l[i]); o.c.push(m1.c[i]); o.v.push(m1.v[i]); }
    else { o.h[n - 1] = Math.max(o.h[n - 1], m1.h[i]); o.l[n - 1] = Math.min(o.l[n - 1], m1.l[i]); o.c[n - 1] = m1.c[i]; o.v[n - 1] += m1.v[i]; }
  }
  for (const k of Object.keys(o)) o[k] = Float64Array.from(o[k]);
  return o;
}
function emaArr(x, n) { const a = 2 / (n + 1), o = new Float64Array(x.length); let e = NaN; for (let i = 0; i < x.length; i++) { e = i === 0 ? x[0] : a * x[i] + (1 - a) * e; o[i] = i >= n - 1 ? e : NaN; } return o; }

const FEATURE_NAMES = [
  // motorun kendi ölçüleri
  'age', 'spread', 'slope', 'ema99', 'rsi', 'utc', 'atr1', 'atr4', 'hour', 'btc4h',
  // fiyat hareketi (işlem yönünde: + = lehimize)
  'r15m', 'r1h', 'r4h', 'r24h', 'r3d', 'r7d', 'pos24h', 'pos7d', 'rv_ratio',
  // hacim ve emir akışı
  'qv24h_log', 'vol_ratio_15m', 'vol_ratio_1h', 'cnt_ratio_1h', 'taker_buy_15m', 'taker_buy_1h', 'taker_buy_4h',
  // BTC (işlem yönünde)
  'btc_r1h', 'btc_r24h',
  // daha büyük zaman dilimleri (işlem yönünde)
  'lassron1h', 'd1_ret', 'd1_vs_ema20', 'd1_vs_ema50', 'listing_days',
  // türev piyasa
  'funding', 'funding_avg3', 'oi_ch1h', 'oi_ch4h', 'oi_ch24h', 'oi_to_vol', 'toptrader_acc', 'toptrader_pos', 'global_ls', 'global_ls_ch4h', 'taker_ls', 'taker_ls_1h'
];

module.exports = async function features(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  LAB.VARIANTS.length = 0; LAB.VARIANTS.push({ id: 'V0', name: 'v3 aynen', neutral: false, spread: false, timeH: 0, cat: 0, side: 'B' });
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const b4 = await C.klines('BTCUSDT', '4h', plan.start - 600 * C.H4, plan.end);
  const bm = LAB.htfModel(b4, LAB.DEFAULT.htf);
  const btc = { t: bm.t, reg: bm.reg };
  const btc1 = await C.klines('BTCUSDT', '1m', plan.start - 2 * DAY, plan.end);
  const btcAt = (t, back) => { const i = lastBefore(btc1.t, t), j = lastBefore(btc1.t, t - back); return i >= 0 && j >= 0 ? Math.log(btc1.c[i] / btc1.c[j]) * 100 : NaN; };
  const NF = FEATURE_NAMES.length;
  const rows = [], lab = { coin: [], side: [], et: [], xt: [], ret: [], fund: [], mae: [], rsn: [] };
  const coins = [], info = [], skipped = [];
  const REASONS = ['TP', 'Lassron dönüş', 'Lassron nötr', 'Ters sinyal', 'Süre stopu', 'Felaket stopu', 'Açık (dönem sonu)', 'Başa baş stop', '1s Lassron dönüş'];
  let doneN = 0;
  await C.pool(syms, 3, async sym => {
    try {
      const k4 = await C.klines(sym, '4h', plan.start - 600 * C.H4, plan.end);
      if (k4.c.length < 200) { skipped.push(sym + ': 4 saatlik geçmiş kısa'); return; }
      // 7 günlük geriye bakış için 1 dk veri 8 gün önceden başlar; işlemler yine plan.start sonrası
      const m1all = await C.klines(sym, '1m', plan.start - 8 * DAY, plan.end);
      const s0 = lastBefore(m1all.t, plan.start - 1) + 1;
      const m1 = {}; for (const k of Object.keys(m1all)) m1[k] = m1all[k].subarray(s0);
      if (m1.c.length < 3 * 1440) { skipped.push(sym + ': 1 dakikalık veri 3 günden az'); return; }
      const F = await C.funding(sym, plan.start - 2 * DAY, plan.end);
      const Mx = await metrics(sym, plan.start - 2 * DAY, plan.end);
      const r = LAB.runCoin(sym, m1, k4, btc, LAB.DEFAULT);
      // yardımcı seriler (tüm geçmiş dahil m1all üzerinde)
      const A = m1all, N = A.t.length;
      const pq = new Float64Array(N + 1), pc = new Float64Array(N + 1), pv = new Float64Array(N + 1), ptb = new Float64Array(N + 1), pr2 = new Float64Array(N + 1);
      for (let i = 0; i < N; i++) { pq[i + 1] = pq[i] + A.q[i]; pc[i + 1] = pc[i] + A.cnt[i]; pv[i + 1] = pv[i] + A.v[i]; ptb[i + 1] = ptb[i] + A.tb[i]; const lr = i ? Math.log(A.c[i] / A.c[i - 1]) : 0; pr2[i + 1] = pr2[i] + lr * lr; }
      const sumR = (P, a, b) => P[b + 1] - P[Math.max(0, a)];   // [a, b]
      const h1 = aggregate(A, H), h1m = LAB.htfModel(h1, LAB.DEFAULT.htf);
      const d1 = aggregate(k4, DAY), e20 = emaArr(d1.c, 20), e50 = emaArr(d1.c, 50);
      const firstT = k4.t[0], listedLate = firstT > plan.start - 590 * C.H4;
      const ci = coins.length; coins.push(sym);
      let nt = 0;
      for (const t of r.trades) {
        const sig = t.sig, gi = s0 + sig, T = A.t[gi], tc = T + MIN; // sinyal mumu kapanışı
        const sgn = t.side === 'L' ? 1 : -1, f = t.f || {};
        const ret = back => gi - back >= 0 ? sgn * Math.log(A.c[gi] / A.c[gi - back]) * 100 : NaN;
        const win = (n) => { let hi = -Infinity, lo = Infinity; for (let j = Math.max(0, gi - n + 1); j <= gi; j++) { if (A.h[j] > hi) hi = A.h[j]; if (A.l[j] < lo) lo = A.l[j]; } return hi > lo ? (A.c[gi] - lo) / (hi - lo) : NaN; };
        const avgQ7 = gi >= 10080 ? sumR(pq, gi - 10079, gi) / 10080 : sumR(pq, 0, gi) / (gi + 1);
        const avgC7 = gi >= 10080 ? sumR(pc, gi - 10079, gi) / 10080 : sumR(pc, 0, gi) / (gi + 1);
        const tbr = n => { const v = sumR(pv, gi - n + 1, gi); return v > 0 ? sumR(ptb, gi - n + 1, gi) / v : NaN; };
        const rv1 = Math.sqrt(sumR(pr2, gi - 59, gi) / 60), rv7 = Math.sqrt(sumR(pr2, Math.max(1, gi - 10079), gi) / Math.min(10080, gi));
        const hk = lastBefore(h1.t, tc - H), dk = lastBefore(d1.t, tc - DAY);
        const fi = lastBefore(F.t, tc);
        const mi = lastBefore(Mx.t, tc - 5 * MIN), m1h = lastBefore(Mx.t, tc - 5 * MIN - H), m4h = lastBefore(Mx.t, tc - 5 * MIN - 4 * H), m24 = lastBefore(Mx.t, tc - 5 * MIN - DAY);
        const fresh = mi >= 0 && tc - Mx.t[mi] < 30 * MIN;
        const och = j => fresh && j >= 0 && Mx.oi[j] > 0 ? (Mx.oi[mi] / Mx.oi[j] - 1) * 100 : NaN;
        let tk1 = NaN; if (fresh) { let s = 0, n = 0; for (let j = mi; j >= 0 && Mx.t[j] > Mx.t[mi] - H; j--) { if (isFinite(Mx.tkr[j])) { s += Mx.tkr[j]; n++; } } tk1 = n ? s / n : NaN; }
        const qv24 = sumR(pq, gi - 1439, gi);
        const row = [
          f.age, f.spread, f.slope, f.ema99, f.rsi, f.utc, f.atr1, f.atr4, f.hour, isFinite(f.btc) ? f.btc * sgn : NaN,
          ret(15), ret(60), ret(240), ret(1440), ret(4320), ret(10080), win(1440), win(10080), rv7 > 0 ? rv1 / rv7 : NaN,
          Math.log10(Math.max(qv24, 1)), avgQ7 > 0 ? sumR(pq, gi - 14, gi) / 15 / avgQ7 : NaN, avgQ7 > 0 ? sumR(pq, gi - 59, gi) / 60 / avgQ7 : NaN, avgC7 > 0 ? sumR(pc, gi - 59, gi) / 60 / avgC7 : NaN, tbr(15), tbr(60), tbr(240),
          sgn * btcAt(tc, H), sgn * btcAt(tc, DAY),
          hk >= 0 ? h1m.reg[hk] * sgn : NaN, dk >= 0 ? sgn * Math.log(d1.c[dk] / d1.o[dk]) * 100 : NaN, dk >= 0 && e20[dk] > 0 ? sgn * (d1.c[dk] / e20[dk] - 1) * 100 : NaN, dk >= 0 && e50[dk] > 0 ? sgn * (d1.c[dk] / e50[dk] - 1) * 100 : NaN,
          listedLate ? (tc - firstT) / DAY : 999,
          fi >= 0 ? sgn * F.r[fi] * 100 : NaN, fi >= 2 ? sgn * (F.r[fi] + F.r[fi - 1] + F.r[fi - 2]) / 3 * 100 : NaN,
          och(m1h), och(m4h), och(m24), fresh && qv24 > 0 ? Mx.oiv[mi] / qv24 : NaN,
          fresh ? Mx.ttc[mi] : NaN, fresh ? Mx.tts[mi] : NaN, fresh ? Mx.glr[mi] : NaN, fresh && m4h >= 0 && Mx.glr[m4h] > 0 ? (Mx.glr[mi] / Mx.glr[m4h] - 1) * 100 : NaN, fresh ? Mx.tkr[mi] : NaN, tk1
        ];
        for (let q = 0; q < NF; q++) rows.push(row[q] === undefined || row[q] === null ? NaN : +row[q]);
        lab.coin.push(ci); lab.side.push(sgn); lab.et.push(Math.round(t.et / MIN)); lab.xt.push(Math.round(t.xt / MIN));
        // funding katkısı (shard.js ile aynı yöntem)
        let fs_ = 0; { let lo = 0, hi = F.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (F.t[m] < t.et) lo = m + 1; else hi = m; } for (let j = lo; j < F.t.length && F.t[j] < t.xt; j++) fs_ += F.r[j]; fs_ = sgn === 1 ? -fs_ : fs_; }
        lab.ret.push(t.ret + fs_); lab.fund.push(fs_); lab.mae.push(t.mae); lab.rsn.push(REASONS.indexOf(t.reason));
        nt++;
      }
      info.push({ sym, trades: nt, metricsRows: Mx.t.length, fundN: F.t.length, listedLate });
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
    finally { doneN++; if (doneN % 5 === 0 || doneN === syms.length) console.log(`[${K}] ${doneN}/${syms.length} coin · ${Math.round((Date.now() - t0) / 1000)} sn · ${(C.stats.bytes / 1048576).toFixed(0)} MB`); }
  });
  const cols = { X: Float32Array.from(rows), coin: Uint16Array.from(lab.coin), side: Int8Array.from(lab.side), et: Uint32Array.from(lab.et), xt: Uint32Array.from(lab.xt), ret: Float32Array.from(lab.ret), fund: Float32Array.from(lab.fund), mae: Float32Array.from(lab.mae), rsn: Int8Array.from(lab.rsn) };
  const meta = [], bufs = []; let off = 0;
  for (const [name, arr] of Object.entries(cols)) { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); meta.push({ name, type: arr.constructor.name, off, len: arr.length }); bufs.push(b); off += b.length; }
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, n: lab.coin.length, nf: NF, featureNames: FEATURE_NAMES, meta, coins, info, skipped, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${lab.coin.length} işlem, ${Math.round((Date.now() - t0) / 60000)} dk`);
};
module.exports.FEATURE_NAMES = FEATURE_NAMES;
