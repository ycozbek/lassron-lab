// EMA99 geri çekilme stratejisi: fiyat EMA99'u yukarı kesince ilk desteğe geri çekilmede long, aşağı kesince ilk dirence tepkide short.
// "İlk destek" iki türlü: (A) EMA99'un kendisi, (B) kesişimden önce kırılan son tepe (short için son dip).
// Giriş türü: (1) seviyeye limit emir, (2) seviyeye değip doğru tarafta kapanınca sonraki açılışta piyasa emri.
// Çıkış (Lassron v3 gibi): hedef 3 ATR (ATR14 x 1,5 x 2), sabit stop yok, 4 saatlik Lassron ters dönünce sonraki açılışta çık.
// İkinci çıkış: aynısı + kapanış EMA99'un yanlış tarafına geçerse sonraki açılışta çık. Lassron karşı yöndeyken giriş yok (v3 gibi).
// Çıktı ortak işlem biçimi (mm_report.js okur).
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');
const TA = require('./ta');
const LAB = require('../engine.js');

const M = 60000, H = 3600000, H4 = 4 * H, DAY = C.DAY;
const TFS = [{ id: '15m', ms: 15 * M, maxBars: 960 }, { id: '1h', ms: H, maxBars: 480 }, { id: '4h', ms: H4, maxBars: 180 }];
const ENTRIES = ['A1 EMA99 seviyesine limit', 'A2 EMA99 dokunup doğru tarafta kapanış', 'B1 kırılan tepe/dibe limit', 'B2 kırılan tepe/dibe dokunup doğru tarafta kapanış'];
const EXITS = ['v3: hedef 3 ATR, 4s Lassron dönünce çık', 'v3 + EMA99 ters tarafta kapanışta çık'];
const FEE_T = 0.0005 + 0.0003, FEE_M = 0.0002; // piyasa emri: komisyon + kayma; limit: maker
const EXPIRE = 48, PIV = 5, WARM = 60 * DAY;
const VARIANTS = []; TFS.forEach(t => ENTRIES.forEach(e => EXITS.forEach(x => VARIANTS.push(`${t.id} · ${e} · ${x}`))));
const vIndex = (t, e, x) => (t * ENTRIES.length + e) * EXITS.length + x;

function aggregate(d, ms) {
  const o = { t: [], o: [], h: [], l: [], c: [], v: [], q: [] };
  for (let i = 0; i < d.t.length; i++) {
    const k = d.t[i] - (d.t[i] % ms), n = o.t.length;
    if (!n || o.t[n - 1] !== k) { o.t.push(k); o.o.push(d.o[i]); o.h.push(d.h[i]); o.l.push(d.l[i]); o.c.push(d.c[i]); o.v.push(d.v[i]); o.q.push(d.q[i] || 0); }
    else { o.h[n - 1] = Math.max(o.h[n - 1], d.h[i]); o.l[n - 1] = Math.min(o.l[n - 1], d.l[i]); o.c[n - 1] = d.c[i]; o.v[n - 1] += d.v[i]; o.q[n - 1] += d.q[i] || 0; }
  }
  for (const k of Object.keys(o)) o[k] = Float64Array.from(o[k]); return o;
}
// taban mumun kapanışında kapanmış son 4s mumunun indeksi
function alignHTF(d, ms, h, hms) { const N = d.t.length, o = new Int32Array(N).fill(-1); let k = -1; for (let i = 0; i < N; i++) { const closeT = d.t[i] + ms; while (k + 1 < h.t.length && h.t[k + 1] + hms <= closeT) k++; o[i] = k; } return o; }

module.exports = async function ema99(K, plan) {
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
        const tf = TFS[ti], d = ti === 0 ? Object.assign({}, d15, { q: d15.q }) : aggregate(d15, tf.ms), N = d.c.length;
        if (N < 300) continue;
        const ema = TA.ema(d.c, 99), atr = TA.atr(d, 14), ri = alignHTF(d, tf.ms, d4, H4);
        const regAt = i => { const k = ri[i]; return k >= 0 ? lm.reg[k] : 0; };
        // 30 günlük günlük ortalama USDT hacmi (sinyal anında)
        const W = Math.round(30 * DAY / tf.ms), pq = new Float64Array(N + 1); for (let j = 0; j < N; j++) pq[j + 1] = pq[j] + (d.q[j] || 0);
        const volAt = j => { const a = Math.max(0, j - W + 1); return (pq[j + 1] - pq[a]) / ((j + 1 - a) * tf.ms / DAY); };
        // onaylanmış pivotlar: p'deki tepe p+PIV'de bilinir
        const lastPH = new Float64Array(N).fill(NaN), lastPL = new Float64Array(N).fill(NaN);
        for (let i = 0; i < N; i++) {
          if (i > 0) { lastPH[i] = lastPH[i - 1]; lastPL[i] = lastPL[i - 1]; }
          const p = i - PIV; if (p < PIV) continue;
          let isH = true, isL = true; for (let j = p - PIV; j <= p + PIV; j++) { if (j === p) continue; if (d.h[j] >= d.h[p]) isH = false; if (d.l[j] <= d.l[p]) isL = false; }
          if (isH) lastPH[i] = d.h[p]; if (isL) lastPL[i] = d.l[p];
        }
        for (let e = 0; e < ENTRIES.length; e++) for (let x = 0; x < EXITS.length; x++) {
          const v = vIndex(ti, e, x), limitE = e === 0 || e === 2, useB = e >= 2;
          let pos = 0, ep = 0, et = 0, ei = 0, tp = NaN, mae = 0, fe = 0, sig = 0, pend = 0, pendSig = 0, pendExit = false;
          const arm = { 1: { on: false, i0: 0, lvl: NaN, brk: false, brkI: 0 }, [-1]: { on: false, i0: 0, lvl: NaN, brk: false, brkI: 0 } };
          const book = (i, px, feeX, rsn, tEx) => {
            let r = Math.max(-1, pos * (px - ep) / ep) - fe - feeX;
            const fs_ = fundSum(et, tEx); r += pos === 1 ? -fs_ : fs_;
            if (et >= plan.start) { T.coin.push(ci); T.v.push(v); T.side.push(pos); T.rsn.push(rsn); T.et.push(Math.round(et / M)); T.xt.push(Math.round(tEx / M)); T.ret.push(r); T.mae.push(mae); T.atrp.push(atr[sig] / d.c[sig]); T.vol.push(volAt(sig)); T.age.push((et - first) / DAY); nT++; }
            pos = 0; tp = NaN;
          };
          const open = (dir, i, px, fee, s) => { pos = dir; ep = px; et = d.t[i]; ei = i; fe = fee; sig = s; mae = 0; const a = atr[s]; tp = a === a ? px + dir * 3 * a : NaN; arm[1].on = false; arm[-1].on = false; };
          for (let i = 100; i < N; i++) {
            const O = d.o[i], Hh = d.h[i], Ll = d.l[i], Cc = d.c[i];
            if (d.t[i] - d.t[i - 1] > 3 * tf.ms) { // kopukluk: pozisyonu önceki kapanıştan kapat, kurulumları sıfırla
              if (pos) { mae = Math.max(mae, 0); book(i - 1, d.c[i - 1], FEE_T, 3, d.t[i - 1] + tf.ms); }
              pend = 0; pendExit = false; arm[1].on = false; arm[-1].on = false; continue;
            }
            // 1) açılıştaki piyasa emirleri
            if (pendExit && pos) book(i, O, FEE_T, 1, d.t[i]);
            pendExit = false;
            if (pend) { if (pos && pos !== pend) book(i, O, FEE_T, 2, d.t[i]); if (!pos) open(pend, i, O, FEE_T, pendSig); pend = 0; }
            // 2) limit girişler (önceki kapanışta bilinen seviyeye)
            let enteredByLimit = false;
            if (limitE) for (const dir of [1, -1]) {
              const a = arm[dir]; if (!a.on || i <= a.i0 || !a.brk || i <= a.brkI) continue;
              const lv = useB ? a.lvl : ema[i - 1]; if (!(lv > 0)) continue;
              if (regAt(i - 1) === -dir) continue;
              const touched = dir === 1 ? Ll <= lv : Hh >= lv;
              if (!touched) continue;
              const gap = dir === 1 ? O < lv : O > lv;
              if (pos === -dir) book(i, gap ? O : lv, FEE_T, 2, d.t[i]);
              if (!pos) { open(dir, i, gap ? O : lv, gap ? FEE_T : FEE_M, i - 1); enteredByLimit = true; }
              break;
            }
            // 3) mum içi: ters hareket ve hedef
            if (pos) {
              const adv = pos === 1 ? (ep - Ll) / ep : (Hh - ep) / ep; if (adv > mae) mae = adv;
              if (!enteredByLimit && tp === tp && (pos === 1 ? Hh >= tp : Ll <= tp)) book(i, pos === 1 ? Math.max(O, tp) : Math.min(O, tp), (pos === 1 ? O >= tp : O <= tp) ? FEE_T : FEE_M, 0, d.t[i]);
            }
            // 4) kapanışta kararlar
            const reg = regAt(i);
            if (pos === 1 && (reg === -1 || (x === 1 && Cc < ema[i]) || i - ei >= tf.maxBars)) pendExit = true;
            if (pos === -1 && (reg === 1 || (x === 1 && Cc > ema[i]) || i - ei >= tf.maxBars)) pendExit = true;
            if (!(ema[i] === ema[i] && ema[i - 1] === ema[i - 1])) continue;
            const up = Cc > ema[i] && d.c[i - 1] <= ema[i - 1], dn = Cc < ema[i] && d.c[i - 1] >= ema[i - 1];
            if (up) { arm[1] = { on: true, i0: i, lvl: useB ? lastPH[i] : NaN, brk: useB ? Cc > lastPH[i] : true, brkI: i }; arm[-1].on = false; if (useB && !(arm[1].lvl > 0)) arm[1].on = false; }
            if (dn) { arm[-1] = { on: true, i0: i, lvl: useB ? lastPL[i] : NaN, brk: useB ? Cc < lastPL[i] : true, brkI: i }; arm[1].on = false; if (useB && !(arm[-1].lvl > 0)) arm[-1].on = false; }
            for (const dir of [1, -1]) {
              const a = arm[dir]; if (!a.on || i === a.i0) continue;
              if ((dir === 1 ? Cc < ema[i] : Cc > ema[i]) || i - a.i0 > EXPIRE) { a.on = false; continue; }
              if (!a.brk) { if (dir === 1 ? Cc > a.lvl : Cc < a.lvl) { a.brk = true; a.brkI = i; } continue; } // seviye henüz kırılmadı
              if (i === a.brkI) continue; // kırılım mumunda geri çekilme sayılmaz
              if (!limitE && reg !== -dir) {
                const lv = useB ? a.lvl : ema[i];
                if (dir === 1 ? (Ll <= lv && Cc > lv) : (Hh >= lv && Cc < lv)) { if (pos !== dir) { pend = dir; pendSig = i; pendExit = false; } a.on = false; }
              }
            }
          }
          if (pos) book(N - 1, d.c[N - 1], FEE_T, 4, d.t[N - 1] + tf.ms);
        }
      }
      coins.push({ sym, n: nT });
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
  });
  const cols = { coin: Uint32Array.from(T.coin), v: Uint8Array.from(T.v), side: Int8Array.from(T.side), rsn: Uint8Array.from(T.rsn), et: Uint32Array.from(T.et), xt: Uint32Array.from(T.xt), ret: Float32Array.from(T.ret), mae: Float32Array.from(T.mae), atrp: Float32Array.from(T.atrp), vol: Float32Array.from(T.vol), age: Float32Array.from(T.age) };
  const meta = [], bufs = []; let off = 0;
  for (const [k, a] of Object.entries(cols)) { const b = Buffer.from(a.buffer, a.byteOffset, a.byteLength); meta.push({ name: k, type: a.constructor.name, off, len: a.length }); bufs.push(b); off += b.length; }
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, kind: 'trades', n: T.ret.length, meta, coins: coins.map(c => c.sym), variants: VARIANTS, reasons: ['Hedef', 'Lassron/EMA99/süre çıkışı', 'Ters giriş', 'Veri kopukluğu', 'Dönem sonu'], skipped, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${T.ret.length} işlem, ${Math.round((Date.now() - t0) / 1000)} sn`);
};
module.exports.VARIANTS = VARIANTS;
