// Bir parça coini işler: veri indir -> v3 ve denemeleri çalıştır -> funding ekle -> sıkıştırılmış sonuç yaz.
// Kullanım: node lab/shard.js <parça_no>
'use strict';
const fs = require('fs');
const zlib = require('zlib');
const C = require('./common');
const LAB = require('../engine.js');

const K = +process.argv[2];
const plan = JSON.parse(fs.readFileSync(process.env.PLAN || 'work/plan.json', 'utf8'));
const OUT = process.env.OUT || 'work/out';
fs.mkdirSync(OUT, { recursive: true });
if (plan.cfg && plan.cfg.mode === 'most') {
  require('./most.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'bbdip') {
  require('./bbdip.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'ema99') {
  require('./ema99.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'rev') {
  require('./rev.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'arb') {
  require('./arb.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'scan2') {
  require('./scan.js').trades(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'scan') {
  require('./scan.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'strat') {
  require('./strat1m.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
if (plan.cfg && plan.cfg.mode === 'features') {
  require('./features.js')(K, plan).catch(e => { fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e) })); console.error(e); process.exitCode = 1; });
  return;
}
// Araştırma çalıştırmasında denemeler ayar dosyasından gelir
if (plan.cfg && Array.isArray(plan.cfg.variants)) { LAB.VARIANTS.length = 0; for (const V of plan.cfg.variants) LAB.VARIANTS.push(Object.assign({ neutral: false, spread: false, timeH: 0, cat: 0, side: 'B' }, V)); }
const NEED1H = LAB.VARIANTS.some(V => V.exitTf === '1h');
const PRICES = !(plan.cfg && plan.cfg.prices === false);
const FK = ['age', 'remain', 'spread', 'slope', 'ema99', 'rsi', 'utc', 'atr1', 'atr4', 'btc', 'hour'];
const VIDX = Object.fromEntries(LAB.VARIANTS.map((V, i) => [V.id, i]));
const REASONS = ['TP', 'Lassron dönüş', 'Lassron nötr', 'Ters sinyal', 'Süre stopu', 'Felaket stopu', 'Açık (dönem sonu)', 'Başa baş stop', '1s Lassron dönüş'];
const RIDX = Object.fromEntries(REASONS.map((r, i) => [r, i]));

const T = { coin: [], v: [], side: [], rsn: [], et: [], xt: [], ep: [], xp: [], ret: [], fund: [], mae: [], mfe: [], feat: [] };
const FEAT = [];
const coins = [], info = [], skipped = [], logs = [];
const t0 = Date.now();

function fundingFor(t, F) {
  if (!F || !F.t.length) return 0;
  let lo = 0, hi = F.t.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (F.t[m] < t.et) lo = m + 1; else hi = m; }
  let s = 0; for (let j = lo; j < F.t.length && F.t[j] < t.xt; j++) s += F.r[j];
  return t.side === 'L' ? -s : s;
}

(async () => {
  const syms = plan.syms.filter((_, i) => i % plan.shards === K);
  const b4 = await C.klines('BTCUSDT', '4h', plan.start - 600 * C.H4, plan.end);
  const bm = LAB.htfModel(b4, LAB.DEFAULT.htf);
  const btc = { t: bm.t, reg: bm.reg };
  let doneN = 0;
  await C.pool(syms, 3, async sym => {
    const ts = Date.now();
    try {
      const k4 = await C.klines(sym, '4h', plan.start - 600 * C.H4, plan.end);
      if (k4.c.length < 200) { skipped.push(sym + ': 4 saatlik geçmiş kısa'); return; }
      const m1 = await C.klines(sym, '1m', plan.start, plan.end);
      if (m1.c.length < 3 * 1440) { skipped.push(sym + ': 1 dakikalık veri 3 günden az'); return; }
      const F = await C.funding(sym, m1.t[0], plan.end);
      const k1h = NEED1H ? await C.klines(sym, '1h', plan.start - 600 * 3600000, plan.end) : null;
      const r = LAB.runCoin(sym, m1, k4, btc, LAB.DEFAULT, k1h);
      const ci = coins.length; coins.push(sym);
      const fmap = new Map();
      for (const t of r.trades) {
        let fi = -1;
        if (t.f) { if (!fmap.has(t.f)) { fmap.set(t.f, FEAT.length); FEAT.push(FK.map(k => (t.f[k] === undefined || t.f[k] === null) ? NaN : +t.f[k])); } fi = fmap.get(t.f); }
        const fs_ = fundingFor(t, F);
        T.coin.push(ci); T.v.push(VIDX[t.v]); T.side.push(t.side === 'L' ? 1 : -1); T.rsn.push(RIDX[t.reason]);
        T.et.push(Math.round(t.et / C.MIN)); T.xt.push(Math.round(t.xt / C.MIN)); T.ep.push(t.ep); T.xp.push(t.xp);
        T.ret.push(t.ret + fs_); T.fund.push(fs_); T.mae.push(t.mae); T.mfe.push(t.mfe); T.feat.push(fi);
      }
      // kontrol için: hacim (son 30 gün ortalama günlük USDT hacmi, yaklaşık = hacim x kapanış)
      let qv = 0; const from30 = m1.t.length - 30 * 1440;
      for (let i = Math.max(0, from30); i < m1.t.length; i++) qv += m1.v[i] * m1.c[i];
      info.push({ sym, bars: r.bars, long: r.signals.long, short: r.signals.short, from: m1.t[0], to: m1.t[m1.t.length - 1], fundN: F.t.length, fundApi: F.apiOk, qvDay: qv / 30, sec: Math.round((Date.now() - ts) / 1000) });
    } catch (e) {
      skipped.push(sym + ': ' + (e && e.message || e));
    } finally {
      doneN++;
      if (doneN % 5 === 0 || doneN === syms.length) console.log(`[${K}] ${doneN}/${syms.length} coin · ${Math.round((Date.now() - t0) / 1000)} sn · ${(C.stats.bytes / 1048576).toFixed(0)} MB indirildi`);
    }
  });

  const cols = {
    coin: Uint16Array.from(T.coin), v: Uint8Array.from(T.v), side: Int8Array.from(T.side), rsn: Uint8Array.from(T.rsn),
    et: Uint32Array.from(T.et), xt: Uint32Array.from(T.xt),
    ...(PRICES ? { ep: Float64Array.from(T.ep), xp: Float64Array.from(T.xp), mfe: Float32Array.from(T.mfe) } : {}),
    ret: Float32Array.from(T.ret), fund: Float32Array.from(T.fund), mae: Float32Array.from(T.mae), feat: Int32Array.from(T.feat),
    feats: Float32Array.from(FEAT.flat())
  };
  const meta = []; const bufs = []; let off = 0;
  for (const [name, arr] of Object.entries(cols)) { const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); meta.push({ name, type: arr.constructor.name, off, len: arr.length }); bufs.push(b); off += b.length; }
  fs.writeFileSync(`${OUT}/shard_${K}.bin.gz`, zlib.gzipSync(Buffer.concat(bufs), { level: 6 }));
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, n: T.coin.length, meta, coins, info, skipped, featKeys: FK, variants: LAB.VARIANTS.map(V => V.id), reasons: REASONS, stats: C.stats, sec: Math.round((Date.now() - t0) / 1000) }));
  console.log(`[${K}] bitti: ${coins.length} coin, ${skipped.length} atlandı, ${T.coin.length} işlem, ${(C.stats.bytes / 1048576).toFixed(0)} MB, ${Math.round((Date.now() - t0) / 60000)} dk`);
})().catch(e => {
  fs.writeFileSync(`${OUT}/shard_${K}.json`, JSON.stringify({ shard: K, error: String(e && e.stack || e), coins, skipped }));
  console.error(e); process.exitCode = 1;
});
