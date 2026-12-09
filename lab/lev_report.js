// Seçilen kombinasyonlar için sermaye bazlı rapor: aynı anda en fazla K işlem, her işlem sermayenin 1/K'sı,
// kaldıraç L. Aylık getiri (% sermaye), en kötü ay, en büyük düşüş, likidasyon. Öğrenme ve doğrulama ayrı.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

module.exports = function lev(files, plan, RES) {
  const cfg = plan.cfg, OUT = path.join(RES, cfg.tag || 'kaldirac');
  fs.mkdirSync(OUT, { recursive: true });
  const parts = []; let N = 0, variants;
  for (const jf of files.filter(f => /shard_\d+\.json$/.test(f)).sort()) {
    const m = JSON.parse(fs.readFileSync(jf, 'utf8')); if (m.error) continue;
    const raw = zlib.gunzipSync(fs.readFileSync(jf.replace(/\.json$/, '.bin.gz')));
    const col = {}; for (const c of m.meta) { const Tp = globalThis[c.type]; col[c.name] = new Tp(raw.buffer.slice(raw.byteOffset + c.off, raw.byteOffset + c.off + c.len * Tp.BYTES_PER_ELEMENT)); }
    parts.push({ m, col }); N += m.n; variants = m.variants;
  }
  const A = { coin: new Uint32Array(N), v: new Uint8Array(N), et: new Uint32Array(N), xt: new Uint32Array(N), ret: new Float32Array(N), mae: new Float32Array(N) };
  let off = 0, cOff = 0;
  for (const { m, col } of parts) { for (const k of Object.keys(A)) A[k].set(col[k], off); for (let i = 0; i < m.n; i++) A.coin[off + i] += cOff; cOff += m.coins.length; off += m.n; }
  const CUT = Math.round(plan.cut / 60000);
  const monthKey = t => { const d = new Date(t * 60000); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  function run(idx, K, L) {
    const o = idx.slice().sort((a, b) => A.et[a] - A.et[b] || A.coin[a] - A.coin[b]); const open = [], taken = [];
    for (const i of o) { for (let j = open.length - 1; j >= 0; j--) if (open[j] <= A.et[i]) open.splice(j, 1); if (open.length < K) { open.push(A.xt[i]); taken.push(i); } }
    const mon = new Map(); let liq = 0;
    for (const i of taken) { const r = A.mae[i] * L >= 0.9 ? (liq++, -1) : A.ret[i] * L; const k = monthKey(A.xt[i]); mon.set(k, (mon.get(k) || 0) + r / K * 100); }
    const keys = [...mon.keys()].sort((a, b) => a - b), cutK = monthKey(CUT);
    const seg = ks => { const v = ks.map(k => mon.get(k)); let eq = 0, pk = 0, dd = 0; for (const x of v) { eq += x; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); } return { avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0, worst: v.length ? Math.min(...v) : 0, pos: v.filter(x => x > 0).length, n: v.length, dd }; };
    return { taken: taken.length, liq, a: seg(keys.filter(k => k < cutK)), b: seg(keys.filter(k => k >= cutK)), monthly: keys.map(k => [k, mon.get(k)]) };
  }
  const f1 = x => isFinite(x) ? x.toFixed(1) : '—';
  const L = [`SERMAYE BAZLI SONUÇ · aynı anda en fazla K işlem, her işleme sermayenin 1/K'sı · aylık getiri sermayenin yüzdesi (bileşiksiz)`, `Öğrenme: ilk 2 yıl · Doğrulama: son yıl`, ''];
  const csv = ['kombinasyon,slot,kaldirac,alinan,likidasyon,ogr_aylik_ort,ogr_en_kotu_ay,ogr_dusus,ogr_arti_ay,dogr_aylik_ort,dogr_en_kotu_ay,dogr_dusus,dogr_arti_ay'];
  variants.forEach((vid, vi) => {
    const V = (cfg.configs || []).find(x => x.id === vid) || { name: vid };
    const idx = []; for (let i = 0; i < N; i++) if (A.v[i] === vi) idx.push(i);
    L.push(`${vid} · ${V.name || ''} · toplam ${idx.length} sinyal`);
    for (const K of [3, 5, 10]) {
      const base = run(idx, K, 1);
      for (const Lv of [1, 2, 3, 5]) {
        const r = Lv === 1 ? base : run(idx, K, Lv);
        L.push(`  ${K} slot, ${Lv}x: aylık ort öğr %${f1(r.a.avg)} (en kötü ay %${f1(r.a.worst)}, düşüş %${f1(r.a.dd)}, artı ay ${r.a.pos}/${r.a.n}) | DOĞR %${f1(r.b.avg)} (en kötü ay %${f1(r.b.worst)}, düşüş %${f1(r.b.dd)}, artı ay ${r.b.pos}/${r.b.n}) · likidasyon ${r.liq}`);
        csv.push([vid, K, Lv, r.taken, r.liq, f1(r.a.avg), f1(r.a.worst), f1(r.a.dd), r.a.pos, f1(r.b.avg), f1(r.b.worst), f1(r.b.dd), r.b.pos].join(','));
      }
      const need = base.a.avg > 0 ? 20 / base.a.avg : Infinity;
      L.push(`  → ${K} slotta aylık %20 için gereken kaldıraç (öğrenmeye göre): ${isFinite(need) ? need.toFixed(1) + 'x' : 'ulaşılamaz (getiri eksi)'}${isFinite(need) ? `, o kaldıraçta öğrenmedeki düşüş ≈ %${f1(base.a.dd * need)}` : ''}`);
    }
    const worst = idx.slice().sort((a, b) => A.ret[a] - A.ret[b]).slice(0, 5), best = idx.slice().sort((a, b) => A.ret[b] - A.ret[a]).slice(0, 5);
    const coinsAll = parts.flatMap(p => p.m.coins);
    const fmtT = i => `${coinsAll[A.coin[i]]} ${new Date(A.et[i] * 60000).toISOString().slice(0, 10)} %${(A.ret[i] * 100).toFixed(1)}`;
    L.push('  en kötü 5: ' + worst.map(fmtT).join(' · ')); L.push('  en iyi 5: ' + best.map(fmtT).join(' · '));
    const r3 = run(idx, 3, 1); L.push('  3 slot 1x aylık: ' + r3.monthly.map(([k, v]) => `${String(k).slice(0, 4)}-${String(k).slice(4)} ${v.toFixed(1)}`).join(' · '));
    L.push('');
  });
  fs.writeFileSync(path.join(OUT, 'kaldirac.txt'), L.join('\n'));
  fs.writeFileSync(path.join(OUT, 'kaldirac.csv'), csv.join('\n'));
  console.log('kaldıraç raporu yazıldı');
};
