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
  const A = { coin: new Uint32Array(N), v: new Uint8Array(N), rsn: new Uint8Array(N), et: new Uint32Array(N), xt: new Uint32Array(N), ret: new Float32Array(N), mae: new Float32Array(N), alt: new Float32Array(N), vol: new Float32Array(N), age: new Float32Array(N) };
  const EXTRA = parts.length && parts.every(p => p.col.alt && p.col.vol && p.col.age);
  let off = 0, cOff = 0;
  for (const { m, col } of parts) { for (const k of Object.keys(A)) if (col[k]) A[k].set(col[k], off); for (let i = 0; i < m.n; i++) A.coin[off + i] += cOff; cOff += m.coins.length; off += m.n; }
  const CUT = Math.round(plan.cut / 60000);
  const monthKey = t => { const d = new Date(t * 60000); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  function run(idx, K, L) {
    const o = idx.slice().sort((a, b) => A.et[a] - A.et[b] || A.coin[a] - A.coin[b]); const open = [], taken = [];
    for (const i of o) { for (let j = open.length - 1; j >= 0; j--) if (open[j] < A.et[i]) open.splice(j, 1); if (open.length < K) { open.push(A.xt[i]); taken.push(i); } }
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
  // Gerçek bot: aynı 4 saatlik mum kapanışında gelen sinyallerin sırası rastgeledir (webhook varış sırası).
  // Sabit coin sırası yerine 100 rastgele sırayla tekrar et; ortanca ve %10/%90 aralığını yaz.
  const mul = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  function pick(idx, K, seed) {
    const R = mul(seed), key = new Float64Array(idx.length); for (let j = 0; j < idx.length; j++) key[j] = R();
    const ord = Array.from(idx.keys()).sort((a, b) => A.et[idx[a]] - A.et[idx[b]] || key[a] - key[b]); const open = [], tk = [];
    for (const j of ord) { const i = idx[j]; for (let q = open.length - 1; q >= 0; q--) if (open[q] < A.et[i]) open.splice(q, 1); if (open.length < K) { open.push(A.xt[i]); tk.push(i); } }
    return tk;
  }
  function evalT(tk, K, Lv, RET) {
    RET = RET || A.ret; const mon = new Map(); let liq = 0;
    for (const i of tk) { const r = A.mae[i] * Lv >= 0.9 ? (liq++, -1) : RET[i] * Lv; const k = monthKey(A.xt[i]); mon.set(k, (mon.get(k) || 0) + r / K * 100); }
    const keys = [...mon.keys()].sort((a, b) => a - b), cutK = monthKey(CUT);
    const seg = ks => { const v = ks.map(k => mon.get(k)); let eq = 0, pk = 0, dd = 0; for (const x of v) { eq += x; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); } return { avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0, worst: v.length ? Math.min(...v) : 0, pos: v.filter(x => x > 0).length, n: v.length, dd }; };
    return { liq, a: seg(keys.filter(k => k < cutK)), b: seg(keys.filter(k => k >= cutK)) };
  }
  const q = (arr, p) => { const s = arr.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };
  const SEEDS = 100, MC = [`RASTGELE SIRA TESTİ · aynı mumda gelen sinyaller ${SEEDS} kez rastgele sıralandı · değerler: ortanca [kötü %10 … iyi %90]`, `Öğrenme: ilk 2/3 · Doğrulama: son 1/3 · aylık getiri sermayenin yüzdesi (bileşiksiz)`];
  // Senaryolar: Tümü = TradingView kuralı (hedef ve stop aynı mumda değerse mumun şekline göre karar).
  // Kötümser = aynı mumda ikisi değdiyse hep stop. Likit = sinyalden önceki 30 gün günlük ort. hacim >= 10 milyon USDT ve coin en az 60 günlük.
  const RETP = new Float32Array(N); for (let i = 0; i < N; i++) RETP[i] = A.rsn[i] === 2 ? A.alt[i] : A.ret[i];
  const LIQ = i => A.vol[i] >= 1e7 && A.age[i] >= 60;
  const SCN = EXTRA ? [['Tümü', null, null], ['Tümü kötümser', null, RETP], ['Likit', LIQ, null], ['Likit kötümser', LIQ, RETP]] : [['Tümü', null, null]];
  if (EXTRA) { let amb = 0, ambT = 0; for (let i = 0; i < N; i++) { if (A.rsn[i] >= 2) amb++; if (A.rsn[i] === 2) ambT++; } MC.push(`Aynı mumda hedef+stop: ${amb} işlem (%${(amb / N * 100).toFixed(1)}), bunların ${ambT} tanesi TradingView kuralıyla hedef sayıldı.`); }
  MC.push('');
  const mcsv = ['kombinasyon,senaryo,slot,kaldirac,ogr_ort_med,ogr_ort_p10,ogr_ort_p90,ogr_dusus_med,dogr_ort_med,dogr_ort_p10,dogr_ort_p90,dogr_dusus_med,dogr_dusus_p90,dogr_en_kotu_ay_med,dogr_arti_ay_med,dogr_ay,dogr_arti_olasilik,likidasyon_med'];
  variants.forEach((vid, vi) => {
    const V = (cfg.configs || []).find(x => x.id === vid) || { name: vid };
    const all = []; for (let i = 0; i < N; i++) if (A.v[i] === vi) all.push(i);
    MC.push(`${vid} · ${V.name || ''}`);
    for (const [sn, flt, RET] of SCN) {
    const idx = flt ? all.filter(flt) : all;
    MC.push(` [${sn}] ${idx.length} sinyal`);
    for (const K of [3, 5, 10, 20]) {
      const res = { 1: [], 2: [], 3: [], 5: [] };
      for (let s = 1; s <= SEEDS; s++) { const tk = pick(idx, K, s * 7919 + K); for (const Lv of [1, 2, 3, 5]) res[Lv].push(evalT(tk, K, Lv, RET)); }
      for (const Lv of [1, 2, 3, 5]) {
        const R = res[Lv], g = f => R.map(f);
        const am = g(r => r.a.avg), bm = g(r => r.b.avg), bdd = g(r => r.b.dd), add = g(r => r.a.dd), bw = g(r => r.b.worst), bp = g(r => r.b.pos), lq = g(r => r.liq);
        const pPos = bm.filter(x => x > 0).length / R.length;
        MC.push(`  ${String(K).padStart(2)} slot ${Lv}x: öğr %${f1(q(am, .5))} [${f1(q(am, .1))} … ${f1(q(am, .9))}] düşüş %${f1(q(add, .5))} | DOĞR %${f1(q(bm, .5))} [${f1(q(bm, .1))} … ${f1(q(bm, .9))}] düşüş %${f1(q(bdd, .5))} (kötü %10: %${f1(q(bdd, .9))}), en kötü ay %${f1(q(bw, .5))}, artı ay ${q(bp, .5)}/${R[0].b.n}, doğrulama artı olasılığı %${Math.round(pPos * 100)} · likidasyon ${q(lq, .5)}`);
        mcsv.push([vid, sn, K, Lv, f1(q(am, .5)), f1(q(am, .1)), f1(q(am, .9)), f1(q(add, .5)), f1(q(bm, .5)), f1(q(bm, .1)), f1(q(bm, .9)), f1(q(bdd, .5)), f1(q(bdd, .9)), f1(q(bw, .5)), q(bp, .5), R[0].b.n, Math.round(pPos * 100), q(lq, .5)].join(','));
      }
    }
    }
    MC.push('');
  });
  // Aynı mumda kaç coin aynı sinyali verdi? (kalabalık sinyal = piyasa geneli hareket) · işlem başı ortalama getiri
  const BK = [[1, 1], [2, 3], [4, 10], [11, 30], [31, 1e9]], BU = ['BURST · aynı 4s mumunda aynı kombinasyondan kaç sinyal geldiğine göre işlem başı ortalama (% , komisyon dahil)', ''];
  variants.forEach((vid, vi) => {
    const cnt = new Map(); for (let i = 0; i < N; i++) if (A.v[i] === vi) { cnt.set(A.et[i], (cnt.get(A.et[i]) || 0) + 1); }
    const acc = BK.map(() => [[0, 0, 0], [0, 0, 0]]);
    for (let i = 0; i < N; i++) if (A.v[i] === vi) { const c = cnt.get(A.et[i]), b = BK.findIndex(([lo, hi]) => c >= lo && c <= hi), p = A.et[i] < CUT ? 0 : 1, r = A.ret[i] * 100; const o = acc[b][p]; o[0]++; o[1] += r; o[2] += r * r; }
    const fm = o => { if (!o[0]) return '—'; const m = o[1] / o[0], sd = Math.sqrt(Math.max(0, o[2] / o[0] - m * m)); return `n=${o[0]} ort %${m.toFixed(3)} t=${(m / (sd || 1) * Math.sqrt(o[0])).toFixed(1)}`; };
    BU.push(vid); BK.forEach(([lo, hi], b) => BU.push(`  ${hi >= 1e9 ? lo + '+' : lo === hi ? lo : lo + '-' + hi} sinyal: öğr ${fm(acc[b][0])} | doğr ${fm(acc[b][1])}`)); BU.push('');
  });
  fs.writeFileSync(path.join(OUT, 'kalabalik.txt'), BU.join('\n'));
  fs.writeFileSync(path.join(OUT, 'kaldirac_rastgele.txt'), MC.join('\n'));
  fs.writeFileSync(path.join(OUT, 'kaldirac_rastgele.csv'), mcsv.join('\n'));
  fs.writeFileSync(path.join(OUT, 'kaldirac.txt'), L.join('\n'));
  fs.writeFileSync(path.join(OUT, 'kaldirac.csv'), csv.join('\n'));
  console.log('kaldıraç raporu yazıldı');
};
