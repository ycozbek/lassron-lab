// Dönüş stratejisi için ayrıntılı rapor: piyasa geneli çöküş mü, tek coine özgü düşüş mü?
// Olay büyüklüğü (son 15 dakikada sinyal veren coin sayısı) ve BTC'nin aynı anda hareketi,
// her ikisi de giriş anında bilinen (nedensel) ölçülerdir.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

module.exports = function report(files, plan, RES) {
  const cfg = plan.cfg, OUT = path.join(RES, cfg.tag || 'strat');
  fs.mkdirSync(OUT, { recursive: true });
  const SLOTS = cfg.slots || 3, USD = cfg.usd || 10;
  const parts = []; let N = 0, variants, featKeys;
  for (const jf of files.filter(f => /shard_\d+\.json$/.test(f)).sort()) {
    const m = JSON.parse(fs.readFileSync(jf, 'utf8')); if (m.error) continue;
    const raw = zlib.gunzipSync(fs.readFileSync(jf.replace(/\.json$/, '.bin.gz')));
    const col = {}; for (const c of m.meta) { const Tp = globalThis[c.type]; col[c.name] = new Tp(raw.buffer.slice(raw.byteOffset + c.off, raw.byteOffset + c.off + c.len * Tp.BYTES_PER_ELEMENT)); }
    parts.push({ m, col }); N += m.n; variants = m.variants; featKeys = m.featKeys;
  }
  const A = { coin: new Uint32Array(N), v: new Uint8Array(N), side: new Int8Array(N), et: new Uint32Array(N), xt: new Uint32Array(N), ret: new Float32Array(N), mae: new Float32Array(N) };
  const nk = featKeys.length, F = {}; for (const k of featKeys) F[k] = new Float32Array(N);
  let off = 0, cOff = 0;
  for (const { m, col } of parts) {
    for (const k of Object.keys(A)) A[k].set(col[k], off);
    for (let i = 0; i < m.n; i++) { A.coin[off + i] += cOff; const fi = col.feat[i]; for (let q = 0; q < nk; q++) F[featKeys[q]][off + i] = fi >= 0 ? col.feats[fi * nk + q] : NaN; }
    cOff += m.coins.length; off += m.n;
  }
  const CUT = Math.round(plan.cut / 60000);
  // olay büyüklüğü: aynı denemede, son 15 dakikada (bu işlem dahil) giriş yapan işlem sayısı
  const cl = new Uint16Array(N);
  variants.forEach((vid, vi) => {
    const idx = []; for (let i = 0; i < N; i++) if (A.v[i] === vi) idx.push(i);
    idx.sort((a, b) => A.et[a] - A.et[b]); let lo = 0;
    for (let h = 0; h < idx.length; h++) { while (A.et[idx[lo]] < A.et[idx[h]] - 15) lo++; let c = h - lo + 1; let k = h + 1; while (k < idx.length && A.et[idx[k]] === A.et[idx[h]]) { k++; } cl[idx[h]] = Math.min(65535, c); }
  });
  function portfolio(sel) {
    const o = sel.slice().sort((a, b) => A.et[a] - A.et[b] || A.coin[a] - A.coin[b]); const open = [], taken = [];
    for (const i of o) { for (let j = open.length - 1; j >= 0; j--) if (open[j] <= A.et[i]) open.splice(j, 1); if (open.length < SLOTS) { open.push(A.xt[i]); taken.push(i); } }
    let usd = 0, a = 0, b = 0, eq = 0, pk = 0, dd = 0; const mon = new Map();
    for (const i of taken.sort((x, y) => A.xt[x] - A.xt[y])) { const p = A.mae[i] >= 0.9 ? -USD : USD * A.ret[i]; usd += p; if (A.et[i] < CUT) a += p; else b += p; eq += p; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); const d = new Date(A.xt[i] * 60000), mk = d.getUTCFullYear() * 100 + d.getUTCMonth(); mon.set(mk, (mon.get(mk) || 0) + p); }
    return { n: taken.length, usd, a, b, dd, pos: [...mon.values()].filter(x => x > 0).length, months: mon.size };
  }
  const st = sel => { let an = 0, as = 0, bn = 0, bs = 0; for (const i of sel) { const r = A.ret[i] * 100; if (A.et[i] < CUT) { an++; as += r; } else { bn++; bs += r; } } return { an, aavg: an ? as / an : 0, bn, bavg: bn ? bs / bn : 0 }; };
  const f3 = x => isFinite(x) ? x.toFixed(3) : '—', f2 = x => isFinite(x) ? x.toFixed(2) : '—';
  const L = [`DÖNÜŞ STRATEJİSİ AYRINTI · ${cfg.tag} · öğrenme / doğrulama ayrımı ${new Date(plan.cut).toISOString().slice(0, 10)}`, ''];
  const filters = [
    ['tümü', () => true],
    ['olay: tek coin (son 15 dk başka sinyal yok)', i => cl[i] === 1],
    ['olay: 2-4 coin', i => cl[i] >= 2 && cl[i] <= 4],
    ['olay: 5-19 coin', i => cl[i] >= 5 && cl[i] <= 19],
    ['olay: 20+ coin', i => cl[i] >= 20],
    ['olay ≥5 coin', i => cl[i] >= 5],
    ['olay ≥10 coin', i => cl[i] >= 10],
    ['BTC 15 dk aynı yönde ≤ -%0,5 (işleme göre)', i => F.btc_r15[i] * A.side[i] <= -0.5],
    ['BTC 15 dk aynı yönde ≤ -%1', i => F.btc_r15[i] * A.side[i] <= -1],
    ['BTC 15 dk sakin (|r| < %0,3)', i => Math.abs(F.btc_r15[i]) < 0.3],
    ['olay ≥5 coin VE BTC ≤ -%0,5', i => cl[i] >= 5 && F.btc_r15[i] * A.side[i] <= -0.5]
  ];
  const csv = ['deneme,filtre,ogr_n,ogr_ort,dogr_n,dogr_ort,bot_alinan,bot_usd,bot_ogr,bot_dogr,bot_dusus,arti_ay,ay'];
  variants.forEach((vid, vi) => {
    const V = (cfg.variants || []).find(x => x.id === vid) || { name: vid };
    L.push(`${vid} ${V.name}`);
    const base = []; for (let i = 0; i < N; i++) if (A.v[i] === vi) base.push(i);
    for (const [nm, fn] of filters) {
      const sel = base.filter(fn), s = st(sel), p = portfolio(sel);
      L.push(`  ${nm.padEnd(44)} öğr n=${String(s.an).padStart(6)} ort=${f3(s.aavg).padStart(7)}% | doğr n=${String(s.bn).padStart(6)} ort=${f3(s.bavg).padStart(7)}% | bot ${f2(p.usd).padStart(8)} USD (öğr ${f2(p.a)} / doğr ${f2(p.b)}) düşüş ${f2(p.dd)} artı ay ${p.pos}/${p.months}`);
      csv.push([vid, `"${nm}"`, s.an, f3(s.aavg), s.bn, f3(s.bavg), p.n, f2(p.usd), f2(p.a), f2(p.b), f2(p.dd), p.pos, p.months].join(','));
    }
    L.push('');
  });
  // aynı anda açık işlem sınırı değişirse ne olur (her işlem 10 USD, kaldıraç 1)
  function portfolioK(sel, K) {
    const o = sel.slice().sort((a, b) => A.et[a] - A.et[b] || A.coin[a] - A.coin[b]); const open = [], taken = []; let peak = 0;
    for (const i of o) { for (let j = open.length - 1; j >= 0; j--) if (open[j] <= A.et[i]) open.splice(j, 1); if (open.length < K) { open.push(A.xt[i]); taken.push(i); peak = Math.max(peak, open.length); } }
    let a = 0, b = 0, eq = 0, pk = 0, dd = 0; const mon = new Map();
    for (const i of taken.sort((x, y) => A.xt[x] - A.xt[y])) { const p = A.mae[i] >= 0.9 ? -USD : USD * A.ret[i]; if (A.et[i] < CUT) a += p; else b += p; eq += p; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); const d = new Date(A.xt[i] * 60000), mk = d.getUTCFullYear() * 100 + d.getUTCMonth(); mon.set(mk, (mon.get(mk) || 0) + p); }
    return { n: taken.length, usd: a + b, a, b, dd, peak, pos: [...mon.values()].filter(x => x > 0).length, months: mon.size };
  }
  const S = ['SLOT SAYISINA GÖRE (her işlem ' + USD + ' USD, kaldıraç 1; gereken teminat = en çok aynı anda açık işlem x ' + USD + ' USD)', ''];
  const scsv = ['deneme,filtre,slot,alinan,usd,ogr_usd,dogr_usd,dusus,en_cok_acik,gereken_teminat,arti_ay,ay'];
  variants.forEach((vid, vi) => {
    const base = []; for (let i = 0; i < N; i++) if (A.v[i] === vi) base.push(i);
    for (const [nm, fn] of filters.filter(f => ['tümü', 'olay ≥10 coin', 'olay ≥5 coin', 'BTC 15 dk aynı yönde ≤ -%1', 'olay ≥5 coin VE BTC ≤ -%0,5'].includes(f[0]))) {
      const sel = base.filter(fn);
      S.push(`${vid} · ${nm}`);
      for (const K of [3, 10, 20, 50, 100000]) {
        const p = portfolioK(sel, K);
        S.push(`  ${(K > 1000 ? 'sınırsız' : K + ' slot').padEnd(9)} alınan ${String(p.n).padStart(6)} · ${f2(p.usd).padStart(9)} USD (öğr ${f2(p.a)} / doğr ${f2(p.b)}) · düşüş ${f2(p.dd)} · en çok açık ${p.peak} (teminat ${p.peak * USD} USD) · artı ay ${p.pos}/${p.months}`);
        scsv.push([vid, `"${nm}"`, K > 1000 ? 'sinirsiz' : K, p.n, f2(p.usd), f2(p.a), f2(p.b), f2(p.dd), p.peak, p.peak * USD, p.pos, p.months].join(','));
      }
    }
    S.push('');
  });
  fs.writeFileSync(path.join(OUT, 'slotlar.txt'), S.join('\n'));
  fs.writeFileSync(path.join(OUT, 'slotlar.csv'), scsv.join('\n'));
  fs.writeFileSync(path.join(OUT, 'ayrinti.txt'), L.join('\n'));
  fs.writeFileSync(path.join(OUT, 'ayrinti.csv'), csv.join('\n'));
  console.log('ayrıntı raporu yazıldı');
};
