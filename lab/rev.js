// Günün en çok yükselen / düşen coinleri: ters yönde vadeli işlem testi için veri.
// Her gün 00:00 UTC'de (Türkiye 03:00) son 24 saatin değişimi hesaplanır. Sıralama analiz adımında yapılır;
// burada her coin-gün için olası işlemlerin sonucu (1-3 gün tutma, stop'lu/stop'suz, long/short, funding) çıkarılır.
// Yalnızca |24s değişim| >= %2 ve 24s hacim >= 2 milyon USDT olan coin-günler saklanır (sıralamada üste çıkabilecekler).
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');

const H = 3600000, DAY = C.DAY;
const HS = [1, 2, 3], SLS = [0.1, 0.2, 0.3];
// kayıt alanları (Float32): coin, gün, ret24, qv24, yaş, sonra her H için:
//   gL, gS   : stop'suz brüt getiri (long, short; short zararı -1 ile sınırlı)
//   mL, mS   : en kötü ters hareket (kaldıraç/likidasyon için)
//   F        : tutma süresindeki funding toplamı (short alır, long öder)
//   sL1..3, sS1..3 : %10/%20/%30 stop ile brüt getiri (açılış stopun ötesindeyse açılıştan)
const PER_H = 5 + 2 * SLS.length;
const HDR = 6; // coin, gün, ret24, qv24, yaş, günlük ATR% (önceki 14 gün ort. (yüksek-düşük)/kapanış)
const NF = HDR + HS.length * PER_H;

module.exports = async function rev(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  const D0 = plan.start - (plan.start % DAY), ND = Math.floor((plan.end - D0) / DAY) - 3; // son 3 gün çıkış için pay
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const recs = [], coins = [], skipped = [];
  let gapDrop = 0;
  await C.pool(syms, 3, async sym => {
    try {
      const P = await C.klines(sym, '1h', D0 - 2 * DAY, plan.end + H);
      if (P.c.length < 24 * 35) { skipped.push(sym + ': veri az'); return; }
      const idx = new Map(); for (let i = 0; i < P.t.length; i++) idx.set(P.t[i], i);
      // kopukluk: ardışık mumlar arasında 3 saatten uzun boşluk (listeden çıkıp geri gelme, ölçek değişimi)
      const gapPre = new Int32Array(P.t.length + 1);
      for (let i = 1; i < P.t.length; i++) gapPre[i + 1] = gapPre[i] + (P.t[i] - P.t[i - 1] > 3 * H ? 1 : 0);
      const hasGap = (a, b) => gapPre[b + 1] - gapPre[a + 1] > 0; // a<i<=b arasında boşluk var mı
      const F = await C.funding(sym, D0 - DAY, plan.end + H).catch(() => ({ t: [], r: [] }));
      { const o = F.t.map((t, n) => [t, F.r[n]]).sort((x, y) => x[0] - y[0]); F.t = o.map(x => x[0]); F.r = o.map(x => x[1]); }
      const fp = new Float64Array(F.t.length + 1); for (let n = 0; n < F.t.length; n++) fp[n + 1] = fp[n] + F.r[n];
      const ub = x => { let lo = 0, hi = F.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (F.t[m] <= x) lo = m + 1; else hi = m; } return lo; }; // x'ten büyük ilk indeks
      const fundSum = (a, b) => fp[ub(b)] - fp[ub(a)]; // (a, b] aralığı
      const first = P.t[0], ci = coins.length; let n0 = 0;
      for (let k = 0; k < ND; k++) {
        const Dk = D0 + k * DAY;
        const iNow = idx.get(Dk - H), iPrev = idx.get(Dk - 25 * H), iEnt = idx.get(Dk);
        if (iNow === undefined || iPrev === undefined || iEnt === undefined) continue;
        if (hasGap(iPrev, iEnt)) { gapDrop++; continue; }
        const ret24 = P.c[iNow] / P.c[iPrev] - 1;
        if (!(Math.abs(ret24) >= 0.02)) continue;
        let qv = 0; for (let i = iNow - 23; i <= iNow; i++) if (i >= 0) qv += P.q[i] || 0;
        if (qv < 2e6) continue;
        const e = P.o[iEnt]; if (!(e > 0)) continue;
        const r = new Float32Array(NF).fill(NaN);
        r[0] = ci; r[1] = k; r[2] = ret24; r[3] = qv; r[4] = (Dk - first) / DAY;
        { let s = 0, n = 0; for (let dd = 1; dd <= 14; dd++) { const a = idx.get(Dk - dd * DAY); if (a === undefined) continue; let hi = -Infinity, lo = Infinity; for (let j = a; j < a + 24 && j < P.t.length; j++) { if (P.h[j] > hi) hi = P.h[j]; if (P.l[j] < lo) lo = P.l[j]; } const cl = P.c[Math.min(a + 23, P.t.length - 1)]; if (cl > 0 && hi > lo) { s += (hi - lo) / cl; n++; } } r[5] = n >= 7 ? s / n : NaN; }
        let ok = false;
        for (let hi = 0; hi < HS.length; hi++) {
          const end = Dk + HS[hi] * DAY, base = HDR + hi * PER_H;
          // pencere: açılışı [Dk, end) olan mumlar; çıkış end'de açılan mumun açılışı
          let j = iEnt, last = -1; while (j < P.t.length && P.t[j] < end) { last = j; j++; }
          if (last < 0) continue;
          if (hasGap(iEnt, last)) { gapDrop++; continue; }
          const iEx = idx.get(end), x = iEx !== undefined ? P.o[iEx] : P.c[last];
          let hiP = -Infinity, loP = Infinity;
          for (let i = iEnt; i <= last; i++) { if (P.h[i] > hiP) hiP = P.h[i]; if (P.l[i] < loP) loP = P.l[i]; }
          r[base] = x / e - 1;
          r[base + 1] = Math.max(-1, -(x / e - 1));
          r[base + 2] = 1 - loP / e;
          r[base + 3] = hiP / e - 1;
          r[base + 4] = fundSum(Dk, end);
          for (let si = 0; si < SLS.length; si++) {
            const s = SLS[si], lvL = e * (1 - s), lvS = e * (1 + s);
            let gl = r[base], gs = r[base + 1];
            for (let i = iEnt; i <= last; i++) { if (P.l[i] <= lvL) { gl = Math.min(P.o[i], lvL) / e - 1; break; } }
            for (let i = iEnt; i <= last; i++) { if (P.h[i] >= lvS) { gs = Math.max(-1, -(Math.max(P.o[i], lvS) / e - 1)); break; } }
            r[base + 5 + si] = gl; r[base + 5 + SLS.length + si] = gs;
          }
          ok = true;
        }
        if (ok) { recs.push(r); n0++; }
      }
      coins.push({ sym, n: n0 });
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
  });
  const buf = Buffer.alloc(recs.length * NF * 4);
  recs.forEach((r, i) => Buffer.from(r.buffer).copy(buf, i * NF * 4));
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(buf, { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, kind: 'rev', D0, ND, NF, HDR, HS, SLS, PER_H, coins, n: recs.length, skipped, gapDrop, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${recs.length} kayıt, ${Math.round((Date.now() - t0) / 1000)} sn`);
};
