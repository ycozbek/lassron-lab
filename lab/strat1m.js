// 1 dakikalık yeni strateji aileleri (v3'ten bağımsız). Her sinyal 1 dk mum kapanışında oluşur,
// sonraki mumun açılışında market emirle girilir; kâr al / stop aynı mum içinde TradingView yol kuralıyla,
// süre stopu ise süre dolunca mum açılışında uygulanır. Komisyon her yön %0,05, funding gerçek geçmişten.
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');
const LAB = require('../engine.js');

const MIN = 60000, DAY = 86400000, W7 = 10080, FEE = 0.0005;
const REASONS = ['TP', 'SL', 'Süre', 'Dönem sonu'];

function rmaATR(d, n) {
  const N = d.c.length, a = new Float64Array(N); let s = 0, v = NaN;
  for (let i = 0; i < N; i++) {
    const tr = i ? Math.max(d.h[i] - d.l[i], Math.abs(d.h[i] - d.c[i - 1]), Math.abs(d.l[i] - d.c[i - 1])) : d.h[i] - d.l[i];
    if (i < n) { s += tr; v = i === n - 1 ? s / n : NaN; } else v = (v * (n - 1) + tr) / n;
    a[i] = v;
  }
  return a;
}
// Kayan en yüksek / en düşük (önceki n mum, mevcut hariç) — tek geçişte
function rollingMaxMin(x, n, isMax) {
  const N = x.length, out = new Float64Array(N).fill(NaN), dq = new Int32Array(N); let h = 0, t = 0;
  for (let i = 0; i < N; i++) {
    if (i >= n) out[i] = x[dq[h]];
    // i'yi ekle (bir sonraki mum için pencereye girer)
    while (t > h && (isMax ? x[dq[t - 1]] <= x[i] : x[dq[t - 1]] >= x[i])) t--;
    dq[t++] = i;
    while (dq[h] <= i - n) h++;
  }
  // out[i] = önceki n mumun (i-n..i-1) değeri olacak şekilde kaydır
  const res = new Float64Array(N).fill(NaN);
  for (let i = n; i < N; i++) res[i] = out[i];
  return res;
}

function signals(V, d, aux) {
  const N = d.c.length, side = new Int8Array(N), dist = new Float64Array(N), tpd = new Float64Array(N), sld = new Float64Array(N), zA = new Float32Array(N), vrA = new Float32Array(N);
  if (V.fam === 'fade' || V.fam === 'follow') {
    const { pr, pr2, pq } = aux;
    for (let i = W7 + 16; i < N; i++) {
      const j = i - 15, n = W7;
      const mu = (pr[j] - pr[j - n]) / n, va = (pr2[j] - pr2[j - n]) / n - mu * mu;
      if (!(va > 0)) continue;
      const mv = Math.log(d.c[i] / d.c[i - 15]), z = mv / (Math.sqrt(va) * Math.sqrt(15));
      const q15 = pq[i + 1] - pq[i - 14], qAvg = (pq[j + 1] - pq[j + 1 - n]) / n * 15;
      if (Math.abs(z) < V.Z || !(qAvg > 0) || q15 < V.volx * qAvg) continue;
      const dd = Math.abs(d.c[i] - d.c[i - 15]), s = Math.sign(mv);
      const sd = V.fam === 'fade' ? -s : s;
      if ((V.side === 'L' && sd < 0) || (V.side === 'S' && sd > 0)) continue;
      side[i] = sd; tpd[i] = V.tpK * dd; sld[i] = V.slK * dd; zA[i] = z; vrA[i] = q15 / qAvg;
    }
  } else if (V.fam === 'crashbuy') {
    // Çöküş tespit edilir (z ≥ Z, hacim ≥ volx), armM dakika boyunca giriş beklenir:
    // BTC son 60 dakikada en az btc60 % düşmüş olmalı (piyasa geneli) ve isteğe göre dönüş teyidi aranır.
    const { pr, pr2, pq, btcIdx, btc } = aux;
    let armK = -1, armDist = 0;
    for (let i = W7 + 16; i < N; i++) {
      const j = i - 15, n = W7;
      const mu = (pr[j] - pr[j - n]) / n, va = (pr2[j] - pr2[j - n]) / n - mu * mu;
      if (va > 0) {
        const mv = Math.log(d.c[i] / d.c[i - 15]), z = mv / (Math.sqrt(va) * Math.sqrt(15));
        const q15 = pq[i + 1] - pq[i - 14], qAvg = (pq[j + 1] - pq[j + 1 - n]) / n * 15;
        if (z <= -V.Z && qAvg > 0 && q15 >= V.volx * qAvg) { armK = i; armDist = d.c[i - 15] - d.c[i]; zA[i] = z; vrA[i] = q15 / qAvg; }
      }
      if (armK < 0 || i - armK > V.armM) continue;
      const b = btcIdx ? btcIdx[i] : -1; if (b < 60 || !btc) continue;
      const b60 = Math.log(btc.c[b] / btc.c[b - 60]) * 100;
      if (b60 > -V.btc60) continue;
      if (V.confirm === 'coin' || V.confirm === 'coinbtc') { if (!(d.c[i] > d.c[i - 3])) continue; }
      if (V.confirm === 'coinbtc') { if (!(btc.c[b] > btc.c[b - 3])) continue; }
      side[i] = 1; tpd[i] = V.tpK * armDist; sld[i] = V.slK * armDist; if (!zA[i]) { zA[i] = zA[armK]; vrA[i] = vrA[armK]; }
      armK = -1;
    }
  } else if (V.fam === 'leadlag') {
    const { btcIdx, btc } = aux;
    if (!btc) return { side, tpd, sld };
    for (let i = 5; i < N; i++) {
      const j = btcIdx[i]; if (j < 5) continue;
      const rb = Math.log(btc.c[j] / btc.c[j - 5]), rc = Math.log(d.c[i] / d.c[i - 5]);
      if (Math.abs(rb) < V.X / 100) continue;
      if (rb > 0 ? rc < V.lag * rb : rc > V.lag * rb) {
        const dd = Math.abs(rb) * d.c[i];
        side[i] = Math.sign(rb); tpd[i] = V.tpK * dd; sld[i] = V.slK * dd;
      }
    }
  } else if (V.fam === 'breakout') {
    const { hh60, ll60, atr60, pq, reg } = aux;
    for (let i = W7 + 16; i < N; i++) {
      if (!(atr60[i] > 0)) continue;
      const q15 = pq[i + 1] - pq[i - 14], qAvg = (pq[i - 14] - pq[i - 14 - W7]) / W7 * 15;
      if (!(qAvg > 0) || q15 < V.volx * qAvg) continue;
      let s = 0;
      if (d.c[i] > hh60[i]) s = 1; else if (d.c[i] < ll60[i]) s = -1;
      if (!s || (V.lassron && reg[i] !== s)) continue;
      side[i] = s; tpd[i] = V.tpK * atr60[i]; sld[i] = V.slK * atr60[i];
    }
  }
  return { side, tpd, sld, zA, vrA };
}

function simulate(V, d, sg) {
  const N = d.c.length, out = [];
  let pos = 0, ep = 0, et = 0, ei = 0, tp = 0, sl = 0, mae = 0, pend = 0, pTP = 0, pSL = 0;
  const close = (i, px, why) => {
    // kâr al limit emirle (maker %0,02) verilirse çıkış komisyonu düşer; diğer çıkışlar market (taker %0,05)
    const r = pos * (px - ep) / ep - FEE - (V.makerTP && why === 'TP' ? 0.0002 : FEE);
    out.push({ side: pos, et, xt: d.t[i], ret: r, mae, rsn: REASONS.indexOf(why), sig: ei - 1 });
    pos = 0;
  };
  for (let i = 0; i < N; i++) {
    const O = d.o[i], Hh = d.h[i], Ll = d.l[i];
    if (pend && !pos) { pos = pend; ep = O; et = d.t[i]; ei = i; tp = O + pos * pTP; sl = O - pos * pSL; mae = 0; pend = 0; }
    if (pos) {
      if (V.timeM && i - ei >= V.timeM) close(i, O, 'Süre');
      else {
        // açılışta boşluk
        if (pos === 1 ? O >= tp : O <= tp) close(i, O, 'TP');
        else if (pos === 1 ? O <= sl : O >= sl) close(i, O, 'SL');
        else {
          const hitT = pos === 1 ? Hh >= tp : Ll <= tp, hitS = pos === 1 ? Ll <= sl : Hh >= sl;
          if (hitT && hitS) { const highFirst = Math.abs(Hh - O) < Math.abs(O - Ll); const tpFirst = pos === 1 ? highFirst : !highFirst; close(i, tpFirst ? tp : sl, tpFirst ? 'TP' : 'SL'); }
          else if (hitT) close(i, tp, 'TP');
          else if (hitS) close(i, sl, 'SL');
          else { const adv = pos === 1 ? (ep - Ll) / ep : (Hh - ep) / ep; if (adv > mae) mae = adv; }
        }
      }
    }
    if (!pos && !pend && sg.side[i] && i + 1 < N && sg.tpd[i] > 0 && sg.sld[i] > 0) { pend = sg.side[i]; pTP = sg.tpd[i]; pSL = sg.sld[i]; }
  }
  if (pos) close(N - 1, d.c[N - 1], 'Dönem sonu');
  return out;
}

module.exports = async function strat(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now(), VARS = plan.cfg.variants;
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const btc = await C.klines('BTCUSDT', '1m', plan.start - 8 * DAY, plan.end);
  const FK = ['btc_r15', 'btc_r60', 'z', 'mv15', 'volr']; const FEAT = [];
  const T = { coin: [], v: [], side: [], rsn: [], et: [], xt: [], ret: [], fund: [], mae: [], feat: [] };
  const coins = [], info = [], skipped = []; let doneN = 0;
  await C.pool(syms, 3, async sym => {
    try {
      const d = await C.klines(sym, '1m', plan.start - 8 * DAY, plan.end);
      if (d.c.length < 10 * 1440) { skipped.push(sym + ': 1 dakikalık veri kısa'); return; }
      const k4 = await C.klines(sym, '4h', plan.start - 600 * C.H4, plan.end);
      const F = await C.funding(sym, plan.start - DAY, plan.end);
      const N = d.c.length, pr = new Float64Array(N + 1), pr2 = new Float64Array(N + 1), pq = new Float64Array(N + 1);
      for (let i = 0; i < N; i++) { const r = i ? Math.log(d.c[i] / d.c[i - 1]) : 0; pr[i + 1] = pr[i] + r; pr2[i + 1] = pr2[i] + r * r; pq[i + 1] = pq[i] + (d.q[i] || d.v[i] * d.c[i]); }
      const aux = { pr, pr2, pq };
      if (VARS.some(V => V.fam === 'breakout')) {
        aux.hh60 = rollingMaxMin(d.h, 60, true); aux.ll60 = rollingMaxMin(d.l, 60, false); aux.atr60 = rmaATR(d, 60);
        const reg = new Int8Array(N);
        if (k4.c.length > 150) { const hm = LAB.htfModel(k4, LAB.DEFAULT.htf), ix = LAB.htfIndexer(hm.t); for (let i = 0; i < N; i++) { const k = ix(d.t[i]); reg[i] = k >= 0 ? hm.reg[k] : 0; } }
        aux.reg = reg;
      }
      if (btc) { const bi = new Int32Array(N); let p = 0; for (let i = 0; i < N; i++) { while (p + 1 < btc.t.length && btc.t[p + 1] <= d.t[i]) p++; bi[i] = btc.t[p] === d.t[i] ? p : -1; } aux.btcIdx = bi; aux.btc = btc; }
      const ci = coins.length; coins.push(sym); let nt = 0;
      VARS.forEach((V, vi) => {
        if (V.fam === 'leadlag' && sym === 'BTCUSDT') return;
        const sg = signals(V, d, aux), tr = simulate(V, d, sg);
        for (const t of tr) {
          if (t.et < plan.start) continue;   // ısınma dönemindeki işlemler sayılmaz
          let fs_ = 0; { let lo = 0, hi = F.t.length; while (lo < hi) { const m = (lo + hi) >> 1; if (F.t[m] < t.et) lo = m + 1; else hi = m; } for (let j = lo; j < F.t.length && F.t[j] < t.xt; j++) fs_ += F.r[j]; fs_ = t.side === 1 ? -fs_ : fs_; }
          T.coin.push(ci); T.v.push(vi); T.side.push(t.side); T.rsn.push(t.rsn); T.et.push(Math.round(t.et / MIN)); T.xt.push(Math.round(t.xt / MIN));
          const k = t.sig, j = aux.btcIdx ? aux.btcIdx[k] : -1;
          const br = back => j >= back ? Math.log(btc.c[j] / btc.c[j - back]) * 100 : NaN;
          FEAT.push([br(15), br(60), sg.zA[k], k >= 15 ? Math.log(d.c[k] / d.c[k - 15]) * 100 : NaN, sg.vrA[k]]);
          T.ret.push(t.ret + fs_); T.fund.push(fs_); T.mae.push(t.mae); T.feat.push(FEAT.length - 1); nt++;
        }
      });
      info.push({ sym, trades: nt, bars: N });
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
    finally { doneN++; if (doneN % 5 === 0 || doneN === syms.length) console.log(`[${K}] ${doneN}/${syms.length} coin · ${Math.round((Date.now() - t0) / 1000)} sn`); }
  });
  const cols = { coin: Uint16Array.from(T.coin), v: Uint8Array.from(T.v), side: Int8Array.from(T.side), rsn: Uint8Array.from(T.rsn), et: Uint32Array.from(T.et), xt: Uint32Array.from(T.xt), ret: Float32Array.from(T.ret), fund: Float32Array.from(T.fund), mae: Float32Array.from(T.mae), feat: Int32Array.from(T.feat), feats: Float32Array.from(FEAT.flat()) };
  const meta = [], bufs = []; let off = 0;
  for (const [name, arr] of Object.entries(cols)) { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); meta.push({ name, type: arr.constructor.name, off, len: arr.length }); bufs.push(b); off += b.length; }
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, n: T.coin.length, meta, coins, info, skipped, featKeys: FK, variants: VARS.map(V => V.id), reasons: REASONS, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${T.coin.length} işlem`);
};
