// Özellik parçalarını birleştirip sıkıştırılmış tek veri dosyası (45 MB'lık parçalar) olarak yazar.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
module.exports = function pack(files, plan, RES) {
  const OUT = path.join(RES, plan.cfg.tag || 'ozellikler');
  fs.mkdirSync(OUT, { recursive: true });
  const shards = files.filter(f => /shard_\d+\.json$/.test(f)).sort().map(f => ({ f, m: JSON.parse(fs.readFileSync(f, 'utf8')) }));
  const coins = [], info = [], skipped = [], errors = [], bufs = {}; let names = null, nf = 0;
  for (const { f, m } of shards) {
    if (m.error) { errors.push(`parça ${m.shard}: ${String(m.error).slice(0, 300)}`); continue; }
    const raw = zlib.gunzipSync(fs.readFileSync(f.replace(/\.json$/, '.bin.gz')));
    names = m.featureNames; nf = m.nf;
    const off = coins.length; m.coins.forEach(s => coins.push(s)); m.info.forEach(x => info.push(x)); m.skipped.forEach(s => skipped.push(s));
    for (const c of m.meta) {
      const Tp = globalThis[c.type]; let a = new Tp(raw.buffer.slice(raw.byteOffset + c.off, raw.byteOffset + c.off + c.len * Tp.BYTES_PER_ELEMENT));
      if (c.name === 'coin') a = Uint16Array.from(a, x => x + off);
      (bufs[c.name] = bufs[c.name] || { type: c.type, parts: [] }).parts.push(Buffer.from(a.buffer, a.byteOffset, a.byteLength));
    }
  }
  const meta = [], all = []; let o = 0;
  for (const [name, b] of Object.entries(bufs)) { const buf = Buffer.concat(b.parts); const Tp = globalThis[b.type]; meta.push({ name, type: b.type, off: o, len: buf.length / Tp.BYTES_PER_ELEMENT }); all.push(buf); o += buf.length; }
  const gz = zlib.gzipSync(Buffer.concat(all), { level: 9 });
  const CH = 45e6, parts = Math.ceil(gz.length / CH);
  for (let p = 0; p < parts; p++) fs.writeFileSync(path.join(OUT, `veri.bin.gz.${p}`), gz.subarray(p * CH, (p + 1) * CH));
  fs.writeFileSync(path.join(OUT, 'veri.json'), JSON.stringify({ start: plan.start, end: plan.end, cut: plan.cut, featureNames: names, nf, meta, coins, info, skipped, errors, parts, bytes: gz.length }));
  console.log(`özellikler: ${coins.length} coin, ${meta.find(m => m.name === 'ret') ? meta.find(m => m.name === 'ret').len : 0} işlem, ${(gz.length / 1e6).toFixed(1)} MB, hata ${errors.length}`);
};
