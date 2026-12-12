// EMA99 üstünde Bollinger alt bandına sert inişte long (short: EMA99 altında üst banda çıkışta short).
// Stop: fiyat EMA99'a dokunduğu an (seviye her mum açılışında bilinen bir önceki EMA99 değeri).
// Giriş: (L) bir önceki mumun alt bandına limit emir, (K) banda değip bandın üstünde kapanınca sonraki açılışta.
// Kâr alma: (v3) hedef 3 ATR + 4s Lassron ters dönünce çık, Lassron karşı yöndeyken giriş yok; (BB) karşı banda değince.
// Aynı mumda hem stop hem hedef değerse kötümser: stop sayılır. Limit girişte aynı mum EMA99'a da indiyse stop sayılır.
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');
const TA = require('./ta');
const LAB = require('../engine.js');

const M = 60000, H = 3600000, H4 = 4 * H, DAY = C.DAY;
const TFS = [{ id: '15m', ms: 15 * M, maxBars: 960 }, { id: '1h', ms: H, maxBars: 480 }, { id: '4h', ms: H4, maxBars: 180 }];
const ENTRIES = ['L alt banda limit', 'K banda değip üstünde kapanış'];
const MULTS = [2, 2.5];
const EXITS = ['kâr: v3 (3 ATR + Lassron)', 'kâr: karşı bant'];
const FEE_T = 0.0005 + 0.0003, FEE_M = 0.0002, WARM = 60 * DAY;
const VARIANTS = []; TFS.forEach(t => ENTRIES.forEach(e => MULTS.forEach(k => EXITS.forEach(x => VARIANTS.push(`${t.id} · BB 20/${String(k).replace('.', ',')} · ${e} · stop EMA99 dokunuş · ${x}`)))));
const vIndex = (t, e, k, x) => ((t * ENTRIES.length + e) * MULTS.length + k) * EXITS.length + x;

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

module.exports = async function bbdip(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const T = { coin: [], v: [], side: [], rsn: [], et: [], xt: [], ret: [], mae: [], atrp: [], vol: [], age: [] };
  const coins = [], skipped = [];
  await C.pool(syms, 2, async sym => {
    try {
      const d15 = await C.klines(sym, '15m', plan.start - WARM, plan.end);
      if (d15.c.length < 96 * 40) { skipped.push(sym + ': veri az'); return; }
      const F = await C.funding(sym, plan.start - DAY, plan.end).catch(() => ({ t: [], r: [] }));
      { const o = F.t.map((t, n) => [t, F.r[n]]).sort((x, y) => x[0] - y[0]); F.t = o.map(x => x[0]); F.r = o.map(x => x[1]); }
      const fp = new Float64Array(F.t.length + 1); for (let n = 0; n < F.t.length; n++) fp[n + 1] = fp[n] + F.r[n];
      const ub = x => { let lo = 0, hi = F.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (F.t[m] <= x) lo = m + 1; else hi = m; } return lo; };
      const fundSum = (a, b) => fp[ub(b)] - fp[ub(a)];
      const d4 = aggregate(d15, H4), lm = LAB.htfModel(d4, LAB.DEFAULT.htf);
      const ci = coins.length, first = d15.t[0]; let nT = 0;
      for (let ti = 0; ti < TFS.length; ti++) {
        const tf = TFS[ti], d = ti === 0 ? d15 : aggregate(d15, tf.ms), N = d.c.length;
        if (N < 300) continue;
        const ema = TA.ema(d.c, 99), atr = TA.atr(d, 14), ri = alignHTF(d, tf.ms, d4, H4);
        const regAt = i => { const k = ri[i]; return k >= 0 ? lm.reg[k] : 0; };
        const W = Math.round(30 * DAY / tf.ms), pq = new Float64Array(N + 1); for (let j = 0; j < N; j++) pq[j + 1] = pq[j] + (d.q[j] || 0);
        const volAt = j => { const a = Math.max(0, j - W + 1); return (pq[j + 1] - pq[a]) / ((j + 1 - a) * tf.ms / DAY); };
        for (let ki = 0; ki < MULTS.length; ki++) {
          const bb = TA.bb(d.c, 20, MULTS[ki]);
          for (let e = 0; e < ENTRIES.length; e++) for (let x = 0; x < EXITS.length; x++) {
            const v = vIndex(ti, e, ki, x), useLas = x === 0;
            let pos = 0, ep = 0, et = 0, ei = 0, tp = NaN, mae = 0, fe = 0, sig = 0, pend = 0, pendSig = 0, pendExit = false;
            const book = (px, feeX, rsn, tEx) => {
              let r = Math.max(-1, pos * (px - ep) / ep) - fe - feeX;
              const f = fundSum(et, tEx); r += pos === 1 ? -f : f;
              if (et >= plan.start) { T.coin.push(ci); T.v.push(v); T.side.push(pos); T.rsn.push(rsn); T.et.push(Math.round(et / M)); T.xt.push(Math.round(tEx / M)); T.ret.push(r); T.mae.push(mae); T.atrp.push(atr[sig] / d.c[sig]); T.vol.push(volAt(sig)); T.age.push((et - first) / DAY); nT++; }
              pos = 0; tp = NaN;
            };
            const open = (dir, i, px, fee, s) => { pos = dir; ep = px; et = d.t[i]; ei = i; fe = fee; sig = s; mae = 0; tp = useLas && atr[s] === atr[s] ? px + dir * 3 * atr[s] : NaN; };
            for (let i = 101; i < N; i++) {
              const O = d.o[i], Hh = d.h[i], Ll = d.l[i], Cc = d.c[i], stopLv = ema[i - 1];
              if (d.t[i] - d.t[i - 1] > 3 * tf.ms) { if (pos) book(d.c[i - 1], FEE_T, 3, d.t[i - 1] + tf.ms); pend = 0; pendExit = false; continue; }
              // 1) açılışta bekleyen piyasa emirleri
              if (pendExit && pos) book(O, FEE_T, 1, d.t[i]);
              pendExit = false;
              if (pend) {
                const ok = pend === 1 ? O > stopLv : O < stopLv; // açılış zaten EMA99'un ters tarafındaysa kurulum geçersiz
                if (ok) { if (pos === -pend) book(O, FEE_T, 2, d.t[i]); if (!pos) open(pend, i, O, FEE_T, pendSig); }
                pend = 0;
              }
              // 2) limit giriş: önceki mumun bandına, bant EMA99'un doğru tarafındaysa
              let limitBar = false;
              if (e === 0 && !pos && !(stopLv !== stopLv)) {
                for (const dir of [1, -1]) {
                  const band = dir === 1 ? bb.l[i - 1] : bb.u[i - 1];
                  if (!(band === band)) continue;
                  if (dir === 1 ? !(band > stopLv && d.c[i - 1] > band) : !(band < stopLv && d.c[i - 1] < band)) continue;
                  if (useLas && regAt(i - 1) === -dir) continue;
                  if (!(dir === 1 ? Ll <= band : Hh >= band)) continue;
                  const gap = dir === 1 ? O < band : O > band;
                  if (gap && (dir === 1 ? O <= stopLv : O >= stopLv)) continue;
                  open(dir, i, gap ? O : band, gap ? FEE_T : FEE_M, i - 1); limitBar = true; break;
                }
              }
              // 3) mum içi: ters hareket, stop (EMA99 dokunuş), hedef
              if (pos) {
                const adv = pos === 1 ? (ep - Ll) / ep : (Hh - ep) / ep; if (adv > mae) mae = adv;
                const hitStop = stopLv === stopLv && (pos === 1 ? Ll <= stopLv : Hh >= stopLv);
                const tgt = useLas ? tp : (pos === 1 ? bb.u[i - 1] : bb.l[i - 1]);
                const hitTp = !limitBar && tgt === tgt && (pos === 1 ? Hh >= tgt : Ll <= tgt);
                if (hitStop) { const px = pos === 1 ? Math.min(O, stopLv) : Math.max(O, stopLv); book(px, FEE_T, 5, d.t[i]); }
                else if (hitTp) { const gp = pos === 1 ? O >= tgt : O <= tgt; book(gp ? O : tgt, gp ? FEE_T : FEE_M, 0, d.t[i]); }
              }
              // 4) kapanışta kararlar
              const reg = regAt(i);
              if (pos && ((useLas && reg === -pos) || i - ei >= tf.maxBars)) pendExit = true;
              if (e === 1 && !(ema[i] !== ema[i])) {
                for (const dir of [1, -1]) {
                  if (pos === dir) continue;
                  const band = dir === 1 ? bb.l[i] : bb.u[i]; if (!(band === band)) continue;
                  const touch = dir === 1 ? (Ll <= band && Cc > band && Ll > ema[i]) : (Hh >= band && Cc < band && Hh < ema[i]);
                  if (!touch) continue;
                  if (useLas && reg === -dir) continue;
                  pend = dir; pendSig = i; break;
                }
              }
            }
            if (pos) book(d.c[N - 1], FEE_T, 4, d.t[N - 1] + tf.ms);
          }
        }
      }
      coins.push({ sym, n: nT });
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
  });
  const cols = { coin: Uint32Array.from(T.coin), v: Uint8Array.from(T.v), side: Int8Array.from(T.side), rsn: Uint8Array.from(T.rsn), et: Uint32Array.from(T.et), xt: Uint32Array.from(T.xt), ret: Float32Array.from(T.ret), mae: Float32Array.from(T.mae), atrp: Float32Array.from(T.atrp), vol: Float32Array.from(T.vol), age: Float32Array.from(T.age) };
  const meta = [], bufs = []; let off = 0;
  for (const [k, a] of Object.entries(cols)) { const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength); meta.push({ name: k, type: a.constructor.name, off, len: a.length }); bufs.push(b); off += b.length; }
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, kind: 'trades', n: T.ret.length, meta, coins: coins.map(c => c.sym), variants: VARIANTS, reasons: ['Hedef', 'Lassron/süre çıkışı', 'Ters giriş', 'Veri kopukluğu', 'Dönem sonu', 'Stop (EMA99)'], skipped, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${T.ret.length} işlem, ${Math.round((Date.now() - t0) / 1000)} sn`);
};
module.exports.VARIANTS = VARIANTS;
