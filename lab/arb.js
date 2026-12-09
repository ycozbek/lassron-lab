// Funding arbitrajı için veri: her coin için 8 saatlik ızgarada funding toplamı, vadeli ve spot fiyat, hacim.
// Spotu olmayan vadeliler atlanır (spotta alıp vadelide açığa satmak için ikisi de gerekir).
// Çıktı: shard_K.json (coin listesi, ızgara) + shard_K.bin.gz (coin başına Float32 diziler).
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');

const H = 3600000, H8 = 8 * H, DAY = C.DAY;
const WARM = 7 * DAY; // sinyal için geriye dönük pay
// Coin başına saklanan diziler (uzunluk S):
//  fund  : (T[k-1], T[k]] aralığında ödenen funding oranlarının toplamı (açığa satan pozisyon pozitifse alır)
//  pc,sc : T[k] anında biten 1 saatlik mumun kapanışı (vadeli, spot; spot ölçek farkı düzeltilmiş)
//  pn,sn : T[k] anında başlayan 1 saatlik mumun kapanışı (karar sonrası uygulama fiyatı)
//  ph    : (T[k-1], T[k]] içinde vadelinin en yüksek fiyatı (açık pozisyonun teminat riski için)
//  sq,pq : aynı aralıkta spot ve vadeli USDT hacmi
const KEYS = ['fund', 'pc', 'sc', 'pn', 'sn', 'ph', 'sq', 'pq'];

async function spotSymbols() {
  const out = new Set(); let marker = '';
  for (let g = 0; g < 40; g++) {
    const url = `${process.env.LIST_BASE || 'https://s3-ap-northeast-1.amazonaws.com/data.binance.vision'}?delimiter=/&prefix=data/spot/monthly/klines/${marker ? '&marker=' + encodeURIComponent(marker) : ''}`;
    const b = await C.get(url); if (!b) break;
    const x = b.toString('utf8');
    for (const m of x.matchAll(/<Prefix>data\/spot\/monthly\/klines\/([^/<]+)\/<\/Prefix>/g)) out.add(m[1]);
    const nm = x.match(/<NextMarker>([^<]+)<\/NextMarker>/);
    if (!/<IsTruncated>true<\/IsTruncated>/.test(x) || !nm) break;
    marker = nm[1];
  }
  return out;
}

// 1000PEPEUSDT → PEPEUSDT gibi: vadelide 1000 ya da 1.000.000 katı fiyatlanan coinler
function spotCandidates(sym) {
  const c = [sym];
  for (const p of ['1000000', '1000', '1M']) if (sym.startsWith(p)) c.push(sym.slice(p.length));
  return c;
}

module.exports = async function arb(K, plan) {
  const OUT = process.env.OUT || 'work/out';
  fs.mkdirSync(OUT, { recursive: true });
  const t0 = Date.now();
  const T0 = plan.start - WARM, T1 = plan.end, S = Math.floor((T1 - T0) / H8) + 1; // T[k] = T0 + k*8s
  const spot = await spotSymbols();
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const coins = [], arrays = [], skipped = [], noSpot = [];
  await C.pool(syms, 2, async sym => {
    try {
      const sp = spotCandidates(sym).find(s => spot.has(s));
      if (!sp) { noSpot.push(sym); return; }
      const P = await C.klines(sym, '1h', T0 - H8, T1 + H);
      if (P.c.length < 24 * 20) { skipped.push(sym + ': vadeli verisi az'); return; }
      const Sx = await C.klines(sp, '1h', Math.max(T0 - H8, P.t[0] - DAY), T1 + H, 6, 'spot');
      if (Sx.c.length < 24 * 20) { skipped.push(sym + ': spot verisi az'); return; }
      // saat → indeks
      const pIdx = new Map(), sIdx = new Map();
      for (let i = 0; i < P.t.length; i++) pIdx.set(P.t[i], i);
      for (let i = 0; i < Sx.t.length; i++) sIdx.set(Sx.t[i], i);
      // ölçek: vadeli/spot oranının ortancası 1, 1000 ya da 1e6'ya yakın olmalı
      const rs = []; for (let i = 0; i < P.t.length; i += 24) { const j = sIdx.get(P.t[i]); if (j !== undefined && Sx.c[j] > 0) rs.push(P.c[i] / Sx.c[j]); }
      if (rs.length < 10) { skipped.push(sym + ': ortak saat az'); return; }
      rs.sort((a, b) => a - b); const med = rs[rs.length >> 1];
      const mult = [1, 1000, 1e6].reduce((b, m) => Math.abs(Math.log(med / m)) < Math.abs(Math.log(med / b)) ? m : b, 1);
      if (Math.abs(Math.log(med / mult)) > 0.15) { skipped.push(`${sym}: spot ${sp} ile fiyat uyuşmuyor (oran ${med.toFixed(4)})`); return; }
      const F = await C.funding(sym, T0 - H8, T1 + H).catch(() => ({ t: [], r: [] }));
      const A = {}; for (const k of KEYS) A[k] = new Float32Array(S).fill(k === 'fund' || k === 'sq' || k === 'pq' ? 0 : NaN);
      for (let n = 0; n < F.t.length; n++) { const k = Math.ceil((F.t[n] - T0 - 60000) / H8); if (k >= 0 && k < S) A.fund[k] += F.r[n]; }
      for (let k = 0; k < S; k++) {
        const Tk = T0 + k * H8;
        const ip = pIdx.get(Tk - H), is = sIdx.get(Tk - H);
        if (ip !== undefined) A.pc[k] = P.c[ip]; if (is !== undefined) A.sc[k] = Sx.c[is] * mult;
        const jp = pIdx.get(Tk), js = sIdx.get(Tk);
        if (jp !== undefined) A.pn[k] = P.c[jp]; if (js !== undefined) A.sn[k] = Sx.c[js] * mult;
        let hi = -Infinity, q1 = 0, q2 = 0;
        for (let h = 7; h >= 0; h--) { const t = Tk - H - h * H, a = pIdx.get(t), b = sIdx.get(t); if (a !== undefined) { if (P.h[a] > hi) hi = P.h[a]; q2 += P.q[a] || 0; } if (b !== undefined) q1 += Sx.q[b] || 0; }
        if (hi > 0) A.ph[k] = hi; A.sq[k] = q1; A.pq[k] = q2;
      }
      coins.push({ sym, spot: sp, mult, fundN: F.t.length }); arrays.push(A);
    } catch (e) { skipped.push(sym + ': ' + (e && e.message || e)); }
  });
  const meta = [], bufs = []; let off = 0;
  arrays.forEach((A, ci) => { for (const k of KEYS) { const b = Buffer.from(A[k].buffer); meta.push({ c: ci, k, off, len: A[k].length }); bufs.push(b); off += b.length; } });
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, kind: 'arb', T0, H8, S, coins, meta, skipped, noSpot, spotListed: spot.size, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin (spotsuz ${noSpot.length}, atlanan ${skipped.length}), ${Math.round((Date.now() - t0) / 1000)} sn`);
};
module.exports.KEYS = KEYS;
