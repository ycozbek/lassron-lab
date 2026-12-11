// Geniş gösterge taraması: 15 dk ve 4 saatlik grafiklerde 30 giriş kuralı x 8 filtre x 6 çıkış x 2 yön.
// Her kombinasyonun her coin ve her ay için sonucu toplanır (işlem listesi tutulmaz, bellek dostu).
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');
const TA = require('./ta');
const LAB = require('../engine.js');

const DAY = 86400000;
const TFS = [{ id: '15m', ms: 900000, htf: '4h', htfMs: 4 * 3600000, timeBars: 16, maxBars: 960 }, { id: '4h', ms: 4 * 3600000, htf: '1d', htfMs: DAY, timeBars: 6, maxBars: 180 }];
const ENTRIES = ['E01 EMA 9/21 kesişimi', 'E02 EMA 20/50 kesişimi', 'E03 EMA 50/200 kesişimi', 'E04 MACD sinyal kesişimi', 'E05 MACD histogram sıfır', 'E06 Supertrend dönüşü', 'E07 Parabolic SAR dönüşü',
  'E08 Donchian 20 kırılımı', 'E09 Donchian 55 kırılımı', 'E10 Bollinger kırılımı', 'E11 Keltner kırılımı', 'E12 DMI kesişimi (ADX>25)', 'E13 Aroon kesişimi', 'E14 Ichimoku TK kesişimi bulut üstünde',
  'E15 Hull MA 55 yön değişimi', 'E16 TRIX sıfır', 'E17 ROC 24 sıfır', 'E18 Squeeze çıkışı', 'E19 Heikin Ashi dönüşü', 'E20 Lassron renk dönüşü', 'E21 Vortex kesişimi', 'E22 KAMA kesişimi',
  'M01 RSI 30/70 dönüşü', 'M02 Stochastic aşırı bölge kesişimi', 'M03 Bollinger geri dönüşü', 'M04 CCI ±100 dönüşü', 'M05 Williams %R dönüşü', 'M06 MFI 20/80 dönüşü', 'M07 StochRSI dönüşü', 'M08 RSI(2) aşırı + SMA200'];
const FILTERS = ['F0 filtre yok', 'F1 EMA200 yönünde', 'F2 ADX>20', 'F3 üst zaman dilimi EMA50 yönünde', 'F4 BTC EMA200 yönünde', 'F5 üst zaman dilimi Lassron yönünde', 'F6 hacim > 1,5x ortalama', 'F7 Choppiness < 50'];
const EXITS = ['X1 ters sinyal', 'X2 ATR hedef 3 / stop 1,5', 'X3 ATR hedef 2 / stop 2', 'X4 Chandelier iz süren stop', 'X5 Supertrend stop', 'X6 süre stopu + ATR stop 2'];
const DIRS = ['sadece long', 'iki yön'];
const NE = ENTRIES.length, NF = FILTERS.length, NX = EXITS.length, ND = 2;
const NC = TFS.length * NE * NF * NX * ND;
const cfgIndex = (t, e, f, x, dd) => ((((t * NE + e) * NF + f) * NX + x) * ND + dd);

function aggregate(d, ms) {
  const o = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (let i = 0; i < d.t.length; i++) { const k = d.t[i] - (d.t[i] % ms), n = o.t.length; if (!n || o.t[n - 1] !== k) { o.t.push(k); o.o.push(d.o[i]); o.h.push(d.h[i]); o.l.push(d.l[i]); o.c.push(d.c[i]); o.v.push(d.v[i]); } else { o.h[n - 1] = Math.max(o.h[n - 1], d.h[i]); o.l[n - 1] = Math.min(o.l[n - 1], d.l[i]); o.c[n - 1] = d.c[i]; o.v[n - 1] += d.v[i]; } }
  for (const k of Object.keys(o)) o[k] = Float64Array.from(o[k]); return o;
}
// taban mumun kapanışında kapanmış son üst zaman dilimi mumunun indeksi
function alignHTF(d, ms, h, hms) { const N = d.t.length, o = new Int32Array(N).fill(-1); let k = -1; for (let i = 0; i < N; i++) { const closeT = d.t[i] + ms; while (k + 1 < h.t.length && h.t[k + 1] + hms <= closeT) k++; o[i] = k; } return o; }
function alignBy(d, b) { const N = d.t.length, o = new Int32Array(N).fill(-1); let p = 0; for (let i = 0; i < N; i++) { while (p + 1 < b.t.length && b.t[p + 1] <= d.t[i]) p++; if (b.t[p] === d.t[i]) o[i] = p; } return o; }

function entries(d) {
  const N = d.c.length, c = d.c, R = [];
  const X = (a, b, i) => a[i] > b[i] && a[i - 1] <= b[i - 1];
  const mk = f => { const L = new Uint8Array(N), S = new Uint8Array(N); for (let i = 2; i < N; i++) { const r = f(i); if (r > 0) L[i] = 1; else if (r < 0) S[i] = 1; } R.push({ L, S }); };
  const cross = (a, b) => i => X(a, b, i) ? 1 : X(b, a, i) ? -1 : 0;
  const e9 = TA.ema(c, 9), e21 = TA.ema(c, 21), e20 = TA.ema(c, 20), e50 = TA.ema(c, 50), e200 = TA.ema(c, 200);
  mk(cross(e9, e21)); mk(cross(e20, e50)); mk(cross(e50, e200));
  const M = TA.macd(c); mk(cross(M.m, M.sig)); const z = new Float64Array(N); mk(cross(M.h, z));
  const st = TA.supertrend(d, 3, 10); mk(i => st.dir[i] === -1 && st.dir[i - 1] === 1 ? 1 : st.dir[i] === 1 && st.dir[i - 1] === -1 ? -1 : 0);
  const ps = TA.psar(d); mk(i => ps.trd[i] === 1 && ps.trd[i - 1] === -1 ? 1 : ps.trd[i] === -1 && ps.trd[i - 1] === 1 ? -1 : 0);
  for (const n of [20, 55]) { const hh = TA.shift(TA.highest(d.h, n), 1), ll = TA.shift(TA.lowest(d.l, n), 1); mk(i => c[i] > hh[i] && !(c[i - 1] > hh[i - 1]) ? 1 : c[i] < ll[i] && !(c[i - 1] < ll[i - 1]) ? -1 : 0); }
  const B = TA.bb(c, 20, 2); mk(i => c[i] > B.u[i] && !(c[i - 1] > B.u[i - 1]) ? 1 : c[i] < B.l[i] && !(c[i - 1] < B.l[i - 1]) ? -1 : 0);
  const K = TA.kc(d, 20, 2, 10); mk(i => c[i] > K.u[i] && !(c[i - 1] > K.u[i - 1]) ? 1 : c[i] < K.l[i] && !(c[i - 1] < K.l[i - 1]) ? -1 : 0);
  const D = TA.dmi(d, 14); mk(i => D.adx[i] > 25 ? (X(D.P, D.M, i) ? 1 : X(D.M, D.P, i) ? -1 : 0) : 0);
  const A = TA.aroon(d, 25); mk(cross(A.up, A.dn));
  const I = TA.ichimoku(d); mk(i => { const top = Math.max(I.cloudA[i], I.cloudB[i]), bot = Math.min(I.cloudA[i], I.cloudB[i]); return X(I.tk, I.kj, i) && c[i] > top ? 1 : X(I.kj, I.tk, i) && c[i] < bot ? -1 : 0; });
  const H = TA.hma(c, 55); mk(i => i > 2 && H[i] > H[i - 1] && H[i - 1] <= H[i - 2] ? 1 : i > 2 && H[i] < H[i - 1] && H[i - 1] >= H[i - 2] ? -1 : 0);
  const T = TA.trix(c, 15); mk(cross(T, z));
  const RC = TA.roc(c, 24); mk(cross(RC, z));
  const B2 = TA.bb(c, 20, 2), K2 = TA.kc(d, 20, 1.5, 20), mom = TA.linregMom(d, 20); const sq = new Uint8Array(N); for (let i = 0; i < N; i++) sq[i] = B2.u[i] < K2.u[i] && B2.l[i] > K2.l[i] ? 1 : 0;
  mk(i => sq[i - 1] && !sq[i] ? (mom[i] > 0 ? 1 : mom[i] < 0 ? -1 : 0) : 0);
  const ha = TA.heikin(d); const g = i => ha.c[i] > ha.o[i]; mk(i => g(i) && g(i - 1) && !g(i - 2) ? 1 : !g(i) && !g(i - 1) && g(i - 2) ? -1 : 0);
  const lm = LAB.htfModel(d, LAB.DEFAULT.htf); mk(i => lm.reg[i] === 1 && lm.reg[i - 1] !== 1 ? 1 : lm.reg[i] === -1 && lm.reg[i - 1] !== -1 ? -1 : 0);
  const V = TA.vortex(d, 14); mk(cross(V.P, V.M));
  const KA = TA.kama(c, 10, 2, 30); mk(cross(c, KA));
  const r14 = TA.rsi(c, 14), L30 = new Float64Array(N).fill(30), L70 = new Float64Array(N).fill(70); mk(i => X(r14, L30, i) ? 1 : X(L70, r14, i) ? -1 : 0);
  const S = TA.stoch(d, 14, 3, 3); mk(i => X(S.K, S.D, i) && S.K[i] < 20 ? 1 : X(S.D, S.K, i) && S.K[i] > 80 ? -1 : 0);
  mk(i => X(c, B.l, i) ? 1 : X(B.u, c, i) ? -1 : 0);
  const cc = TA.cci(d, 20), m100 = new Float64Array(N).fill(-100), p100 = new Float64Array(N).fill(100); mk(i => X(cc, m100, i) ? 1 : X(p100, cc, i) ? -1 : 0);
  const w = TA.willr(d, 14), m80 = new Float64Array(N).fill(-80), m20 = new Float64Array(N).fill(-20); mk(i => X(w, m80, i) ? 1 : X(m20, w, i) ? -1 : 0);
  const mf = TA.mfi(d, 14), l20 = new Float64Array(N).fill(20), l80 = new Float64Array(N).fill(80); mk(i => X(mf, l20, i) ? 1 : X(l80, mf, i) ? -1 : 0);
  const sr = TA.stochRsi(c, 14, 14, 3, 3); mk(i => X(sr.K, l20, i) ? 1 : X(l80, sr.K, i) ? -1 : 0);
  const r2 = TA.rsi(c, 2), s200 = TA.sma(c, 200); mk(i => r2[i] < 10 && c[i] > s200[i] && !(r2[i - 1] < 10) ? 1 : r2[i] > 90 && c[i] < s200[i] && !(r2[i - 1] > 90) ? -1 : 0);
  return { R, e200, atr14: TA.atr(d, 14), atr22: TA.atr(d, 22), stDir: st.dir, adx: D.adx };
}
function filters(d, base, htf, hIdx, btc, bIdx) {
  const N = d.c.length, c = d.c, out = [];
  const mk = f => { const L = new Uint8Array(N), S = new Uint8Array(N); for (let i = 0; i < N; i++) { const r = f(i); if (r === 0) { L[i] = 1; S[i] = 1; } else if (r > 0) L[i] = 1; else if (r < 0) S[i] = 1; } out.push({ L, S }); };
  // r: 0 = iki yöne de izin, +1 = sadece long, -1 = sadece short, NaN = hiçbiri
  mk(() => 0);
  mk(i => c[i] > base.e200[i] ? 1 : c[i] < base.e200[i] ? -1 : NaN);
  mk(i => base.adx[i] > 20 ? 0 : NaN);
  const he = TA.ema(htf.c, 50); mk(i => { const k = hIdx[i]; return k < 0 || !(he[k] === he[k]) ? NaN : htf.c[k] > he[k] ? 1 : -1; });
  const be = btc ? TA.ema(btc.c, 200) : null; mk(i => { const k = bIdx ? bIdx[i] : -1; return k < 0 || !(be[k] === be[k]) ? NaN : btc.c[k] > be[k] ? 1 : -1; });
  const hl = LAB.htfModel(htf, LAB.DEFAULT.htf); mk(i => { const k = hIdx[i]; return k < 0 ? NaN : hl.reg[k] === 1 ? 1 : hl.reg[k] === -1 ? -1 : NaN; });
  const vs = TA.sma(d.v, 20); mk(i => d.v[i] > 1.5 * vs[i] ? 0 : NaN);
  const ch = TA.chop(d, 14); mk(i => ch[i] < 50 ? 0 : NaN);
  return out;
}

// Bir kombinasyonu simüle et; sonuçları acc'ye (ay bazında) ve coin toplamına yaz.
function simulate(d, tf, ent, ER, FL, x, both, acc, cfg, monthOf, startT, cut, coinAcc, F, sink) {
  const N = d.c.length, FEE = 0.0005, MAKER = 0.0002;
  let pos = 0, ep = 0, et = 0, ei = 0, tp = 0, sl = NaN, ext = 0, pend = 0, pendExit = false, sigATR = 0, mae = 0, why = 0;
  const retOf = (i, px, fee2) => {
    let r = Math.max(-1, pos * (px - ep) / ep) - FEE - fee2;
    if (F && F.t.length) { let lo = 0, hi = F.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (F.t[m] < et) lo = m + 1; else hi = m; } let s = 0; for (let j = lo; j < F.t.length && F.t[j] < d.t[i]; j++) s += F.r[j]; r += pos === 1 ? -s : s; }
    return r;
  };
  // amb: hedef ve stop aynı mumda değdi (sıra bilinmiyor). alt: diğer sonuç olsaydı getiri.
  const book = (i, px, fee2, amb, alt) => {
    const r = retOf(i, px, fee2);
    if (et >= startT && sink) sink.push({ side: pos, et, ei, xt: d.t[i], ret: r, mae, rsn: amb ? (fee2 === MAKER ? 2 : 3) : (fee2 === MAKER ? 0 : 1), alt: amb ? alt : r });
    if (et >= startT && acc) {
      const m = monthOf(d.t[i]), o = (cfg * acc.M + m) * 7, rr = r * 100;
      acc.a[o] += 1; acc.a[o + 1] += rr; acc.a[o + 2] += rr * rr; if (rr > 0) { acc.a[o + 3] += 1; acc.a[o + 4] += rr; } else acc.a[o + 5] -= rr; acc.a[o + 6] += i - ei;
      const co = cfg * 4 + (et < cut ? 0 : 2); coinAcc[co] += 1; coinAcc[co + 1] += rr;
    }
    pos = 0;
  };
  const L = ER.L, S = ER.S, fL = FL.L, fS = FL.S, atr = ent.atr14, maxBars = tf.maxBars;
  for (let i = 0; i < N; i++) {
    const O = d.o[i], Hh = d.h[i], Ll = d.l[i];
    // veri kopukluğu (listeden çıkma, işlemin durması, fiyat ölçeği değişimi): açık işlem son temiz kapanıştan kapatılır, bekleyen emir iptal
    if (i > 0 && (d.t[i] - d.t[i - 1] > 3 * tf.ms || Math.abs(Math.log(O / d.c[i - 1])) > 0.4)) { if (pos) { const t0_ = d.t[i]; d.t[i] = d.t[i - 1]; book(i, d.c[i - 1], FEE); d.t[i] = t0_; } pend = 0; pendExit = false; }
    if (pos && i - ei >= maxBars) book(i, O, FEE);
    if (pendExit && pos) { book(i, O, FEE); pendExit = false; }
    if (pend && !pos) {
      pos = pend; ep = O; et = d.t[i]; ei = i; ext = pos === 1 ? Hh : Ll; pend = 0; mae = 0;
      if (x === 1) { tp = ep + pos * 3 * sigATR; sl = ep - pos * 1.5 * sigATR; } else if (x === 2) { tp = ep + pos * 2 * sigATR; sl = ep - pos * 2 * sigATR; }
      else if (x === 3) { sl = ep - pos * 3 * ent.atr22[i - 1 >= 0 ? i - 1 : 0]; tp = NaN; } else if (x === 5) { sl = ep - pos * 2 * sigATR; tp = NaN; } else { tp = NaN; sl = NaN; }
    }
    if (pos) {
      // çıkış mumundaki ters hareket de kaldıraç/likidasyon için sayılır (stop varsa stop mesafesiyle sınırlı, boşluklu açılış hariç)
      { let adv = pos === 1 ? (ep - Ll) / ep : (Hh - ep) / ep; if (sl === sl) { const sd = pos * (ep - sl) / ep, od = pos * (ep - O) / ep; adv = Math.min(adv, Math.max(sd, od)); } if (adv > mae) mae = adv; }
      if (x === 5 && i - ei >= tf.timeBars) book(i, O, FEE);
      else if (tp === tp || sl === sl) {
        const hitT = tp === tp && (pos === 1 ? Hh >= tp : Ll <= tp), hitS = sl === sl && (pos === 1 ? Ll <= sl : Hh >= sl);
        const gapT = tp === tp && (pos === 1 ? O >= tp : O <= tp), gapS = sl === sl && (pos === 1 ? O <= sl : O >= sl);
        if (gapT) book(i, O, MAKER); else if (gapS) book(i, O, FEE);
        else if (hitT && hitS) { const hf = Math.abs(Hh - O) < Math.abs(O - Ll), tf_ = pos === 1 ? hf : !hf, rT = retOf(i, tp, MAKER), rS = retOf(i, sl, FEE); if (tf_) book(i, tp, MAKER, 1, rS); else book(i, sl, FEE, 1, rT); }
        else if (hitT) book(i, tp, MAKER); else if (hitS) book(i, sl, FEE);
      }
      if (pos) { const adv = pos === 1 ? (ep - Ll) / ep : (Hh - ep) / ep; if (adv > mae) mae = adv; }
      if (pos && x === 3) { if (pos === 1) { ext = Math.max(ext, Hh); const s = ext - 3 * ent.atr22[i]; if (s > sl || !(sl === sl)) sl = s; } else { ext = Math.min(ext, Ll); const s = ext + 3 * ent.atr22[i]; if (s < sl || !(sl === sl)) sl = s; } }
    }
    // mum kapanışı: çıkış ve giriş kararları (bir sonraki mumun açılışında uygulanır)
    if (pos) {
      if (x === 0 && (pos === 1 ? S[i] : L[i])) { pendExit = true; if (both && (pos === 1 ? fS[i] : fL[i])) pend = -pos; }
      else if (x === 4 && (pos === 1 ? ent.stDir[i] === 1 : ent.stDir[i] === -1)) pendExit = true;
    } else if (!pend) {
      if (L[i] && fL[i]) { pend = 1; sigATR = atr[i]; } else if (both && S[i] && fS[i]) { pend = -1; sigATR = atr[i]; }
      if (pend && !(sigATR > 0) && x !== 0 && x !== 4) pend = 0;
    }
    if (pend && pos && !pendExit) pend = 0;
    if (pend && pendExit) sigATR = atr[i];
  }
  if (pos) book(N - 1, d.c[N - 1], FEE);
}

module.exports = async function scan(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  const startT = plan.start, endT = plan.end, cut = plan.cut, warm = 120 * DAY;
  const d0 = new Date(startT), y0 = d0.getUTCFullYear(), m0 = d0.getUTCMonth();
  const M = (new Date(endT).getUTCFullYear() - y0) * 12 + new Date(endT).getUTCMonth() - m0 + 1;
  const monthOf = t => { const d = new Date(t); return Math.max(0, Math.min(M - 1, (d.getUTCFullYear() - y0) * 12 + d.getUTCMonth() - m0)); };
  const acc = { M, a: new Float64Array(NC * M * 7) };
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const btc = {}; for (const tf of TFS) btc[tf.id] = await C.klines('BTCUSDT', tf.id, startT - warm, endT);
  const coins = [], coinAccs = [], skipped = []; let doneN = 0;
  await C.pool(syms, 2, async sym => {
    try {
      const F = await C.funding(sym, startT - 7 * DAY, endT).catch(() => null);
      const cAcc = new Float32Array(NC * 4); let any = false;
      for (let t = 0; t < TFS.length; t++) {
        const tf = TFS[t];
        const d = await C.klines(sym, tf.id, startT - warm, endT);
        if (d.c.length < 400 || d.t[d.t.length - 1] < startT + 30 * DAY) continue;
        any = true;
        const htf = aggregate(d, tf.htfMs), hIdx = alignHTF(d, tf.ms, htf, tf.htfMs), bIdx = alignBy(d, btc[tf.id]);
        const ent = entries(d), FL = filters(d, ent, htf, hIdx, btc[tf.id], bIdx);
        for (let e = 0; e < NE; e++) for (let f = 0; f < NF; f++) for (let x = 0; x < NX; x++) for (let dd = 0; dd < ND; dd++)
          simulate(d, tf, ent, ent.R[e], FL[f], x, dd === 1, acc, cfgIndex(t, e, f, x, dd), monthOf, startT, cut, cAcc, F);
      }
      if (any) { coins.push(sym); coinAccs.push(cAcc); } else skipped.push(sym + ': veri kısa');
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
    finally { doneN++; if (doneN % 4 === 0 || doneN === syms.length) console.log(`[${K}] ${doneN}/${syms.length} coin · ${Math.round((Date.now() - t0) / 1000)} sn`); }
  });
  const coinBuf = new Float32Array(coins.length * NC * 4); coinAccs.forEach((a, i) => coinBuf.set(a, i * NC * 4));
  const bufs = [Buffer.from(acc.a.buffer), Buffer.from(coinBuf.buffer)];
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, scan: true, NC, M, coins, skipped, accBytes: bufs[0].length, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${Math.round((Date.now() - t0) / 60000)} dk`);
};
// Seçilen kombinasyonlar için işlem listesi (bot taklidi ve kaldıraç tablosu için)
module.exports.trades = async function scan2(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now(), startT = plan.start, endT = plan.end, cut = plan.cut, warm = 120 * DAY;
  const SEL = plan.cfg.configs; // [{id, t, e, f, x, dd}]
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const btc = {}; for (const tf of TFS) if (SEL.some(s => s.t === TFS.indexOf(tf))) btc[tf.id] = await C.klines('BTCUSDT', tf.id, startT - warm, endT);
  const T = { coin: [], v: [], side: [], rsn: [], et: [], xt: [], ret: [], fund: [], mae: [], feat: [], alt: [], vol: [], age: [], atrp: [] }; const coins = [], skipped = [];
  await C.pool(syms, 2, async sym => {
    try {
      const F = await C.funding(sym, startT - 7 * DAY, endT).catch(() => null);
      let ci = -1;
      for (let t = 0; t < TFS.length; t++) {
        const mine = SEL.map((s, vi) => ({ s, vi })).filter(o => o.s.t === t); if (!mine.length) continue;
        const tf = TFS[t], d = await C.klines(sym, tf.id, startT - warm, endT);
        if (d.c.length < 400 || d.t[d.t.length - 1] < startT + 30 * DAY) continue;
        if (ci < 0) { ci = coins.length; coins.push(sym); }
        // likidite: sinyalden önceki 30 günün günlük ortalama USDT hacmi; yaş: verideki ilk mumdan bu yana gün
        const W = Math.round(30 * DAY / tf.ms), pq = new Float64Array(d.c.length + 1); for (let j = 0; j < d.c.length; j++) pq[j + 1] = pq[j] + (d.q[j] || 0);
        const volAt = j => { const a = Math.max(0, j - W); return j > a ? (pq[j] - pq[a]) / ((j - a) * tf.ms / DAY) : 0; };
        const htf = aggregate(d, tf.htfMs), ent = entries(d), FL = filters(d, ent, htf, alignHTF(d, tf.ms, htf, tf.htfMs), btc[tf.id], alignBy(d, btc[tf.id]));
        for (const { s, vi } of mine) {
          const sink = []; simulate(d, tf, ent, ent.R[s.e], FL[s.f], s.x, s.dd === 1, null, 0, null, startT, cut, new Float32Array(NC * 4), F, sink);
          for (const tr of sink) { T.coin.push(ci); T.v.push(vi); T.side.push(tr.side); T.rsn.push(tr.rsn); T.et.push(Math.round(tr.et / 60000)); T.xt.push(Math.round(tr.xt / 60000)); T.ret.push(tr.ret); T.fund.push(0); T.mae.push(tr.mae); T.feat.push(-1); T.alt.push(tr.alt); T.atrp.push(tr.ei > 0 ? ent.atr14[tr.ei - 1] / d.c[tr.ei - 1] : NaN); T.vol.push(volAt(tr.ei)); T.age.push((tr.et - d.t[0]) / DAY); }
        }
      }
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
  });
  const cols = { coin: Uint16Array.from(T.coin), v: Uint8Array.from(T.v), side: Int8Array.from(T.side), rsn: Uint8Array.from(T.rsn), et: Uint32Array.from(T.et), xt: Uint32Array.from(T.xt), ret: Float32Array.from(T.ret), fund: Float32Array.from(T.fund), mae: Float32Array.from(T.mae), feat: Int32Array.from(T.feat), feats: new Float32Array(0), alt: Float32Array.from(T.alt), vol: Float32Array.from(T.vol), age: Float32Array.from(T.age), atrp: Float32Array.from(T.atrp) };
  const meta = [], bufs = []; let off = 0;
  for (const [name, arr] of Object.entries(cols)) { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); meta.push({ name, type: arr.constructor.name, off, len: arr.length }); bufs.push(b); off += b.length; }
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, n: T.coin.length, meta, coins, info: [], skipped, featKeys: ['yok'], kind: 'trades', variants: SEL.map(s => s.id), variantNames: SEL.map(s => s.name), reasons: ['TP', 'Diğer', 'Aynı mumda ikisi: TP sayıldı', 'Aynı mumda ikisi: stop sayıldı'], sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${T.coin.length} işlem`);
};
module.exports.META = { TFS: TFS.map(t => t.id), ENTRIES, FILTERS, EXITS, DIRS, NE, NF, NX, ND, NC };
