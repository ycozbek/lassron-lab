// Araştırma analizi: her çıkış denemesi için giriş filtrelerini YALNIZCA öğrenme döneminde (ilk üçte iki) arar,
// bulunan kuralları doğrulama döneminde (son üçte bir) sınar. Ayrıca botun birebir taklidi (aynı anda en fazla
// 3 işlem, işlem başı 10 USD, kaldıraç 1) hesaplanır. Ayar dosyasında "rules" verilirse arama yapılmaz,
// sadece o kurallar değerlendirilir (geçmiş yıl sınaması için).
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

module.exports = function research(files, plan, RES) {
  const MIN = 60000;
  const cfg = plan.cfg || {};
  const OUT = path.join(RES, cfg.tag || 'arastirma');
  fs.mkdirSync(OUT, { recursive: true });
  const SLOTS = cfg.slots || 3, USD = cfg.usd || 10, LEV = cfg.leverage || 1;
  const iso = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
  const f1 = x => isFinite(x) ? x.toFixed(1) : '—', f2 = x => isFinite(x) ? x.toFixed(2) : '—', f3 = x => isFinite(x) ? x.toFixed(3) : '—';

  // ---------- yükle ----------
  const parts = []; let N = 0, variants = null, reasons = null, featKeys = null;
  const coins = [], info = [], skipped = [], featRows = [];
  for (const jf of files.filter(f => /shard_\d+\.json$/.test(f)).sort()) {
    const m = JSON.parse(fs.readFileSync(jf, 'utf8'));
    if (m.error) { (m.skipped || []).forEach(s => skipped.push(s)); continue; }
    const raw = zlib.gunzipSync(fs.readFileSync(jf.replace(/\.json$/, '.bin.gz')));
    const col = {}; for (const c of m.meta) { const Tp = globalThis[c.type]; col[c.name] = new Tp(raw.buffer.slice(raw.byteOffset + c.off, raw.byteOffset + c.off + c.len * Tp.BYTES_PER_ELEMENT)); }
    parts.push({ m, col }); N += m.n; variants = m.variants; reasons = m.reasons; featKeys = m.featKeys;
  }
  const A = { coin: new Uint32Array(N), v: new Uint8Array(N), side: new Int8Array(N), rsn: new Uint8Array(N), et: new Uint32Array(N), xt: new Uint32Array(N), ret: new Float32Array(N), mae: new Float32Array(N), feat: new Int32Array(N) };
  let off = 0, fOff = 0;
  for (const { m, col } of parts) {
    const cOff = coins.length; m.coins.forEach(s => coins.push(s)); m.info.forEach(x => info.push(x)); m.skipped.forEach(s => skipped.push(s));
    for (const k of Object.keys(A)) A[k].set(col[k], off);
    for (let i = 0; i < m.n; i++) { A.coin[off + i] += cOff; if (A.feat[off + i] >= 0) A.feat[off + i] += fOff; }
    const nk = featKeys.length, nf = col.feats.length / nk; featRows.push(col.feats); fOff += nf; off += m.n;
  }
  const FE = new Float32Array(fOff * featKeys.length); { let o = 0; for (const f of featRows) { FE.set(f, o); o += f.length; } }
  const CUT = Math.round(plan.cut / MIN);
  const seg = i => A.et[i] < CUT ? 0 : 1;
  const fk = k => featKeys.indexOf(k);
  // giriş anında bilinen ölçüler (kalan süre GELECEK bilgisi olduğu için kullanılmaz)
  const FEATS = [
    ['age', 'Trend yaşı (4s mum)', i => FE[A.feat[i] * featKeys.length + fk('age')]],
    ['spread', 'EMA farkı / eşik', i => FE[A.feat[i] * featKeys.length + fk('spread')]],
    ['slope', 'EMA farkı değişimi (ATR, trend yönünde)', i => FE[A.feat[i] * featKeys.length + fk('slope')]],
    ['ema99', 'EMA99 uzaklığı (ATR)', i => FE[A.feat[i] * featKeys.length + fk('ema99')]],
    ['rsi', 'RSI', i => FE[A.feat[i] * featKeys.length + fk('rsi')]],
    ['utc', 'UTC açılışından değişim %', i => FE[A.feat[i] * featKeys.length + fk('utc')]],
    ['atr1', '1 dk ATR %', i => FE[A.feat[i] * featKeys.length + fk('atr1')]],
    ['atr4', '4s ATR %', i => FE[A.feat[i] * featKeys.length + fk('atr4')]],
    ['hour', 'Saat (UTC)', i => FE[A.feat[i] * featKeys.length + fk('hour')]],
    ['btc', 'BTC rejimi işlem yönünde (+1 aynı, -1 ters)', i => FE[A.feat[i] * featKeys.length + fk('btc')] * A.side[i]],
    ['side', 'Yön (+1 long, -1 short)', i => A.side[i]]
  ];
  const byVar = variants.map(() => []);
  for (let i = 0; i < N; i++) byVar[A.v[i]].push(i);
  const varDefs = Object.fromEntries((cfg.variants || []).map(V => [V.id, V]));

  // ---------- bot taklidi ----------
  function portfolio(idx) {
    const o = Uint32Array.from(idx).sort((a, b) => A.et[a] - A.et[b] || A.coin[a] - A.coin[b]);
    const open = [], taken = [];
    for (const i of o) { for (let j = open.length - 1; j >= 0; j--) if (open[j] <= A.et[i]) open.splice(j, 1); if (open.length < SLOTS) { open.push(A.xt[i]); taken.push(i); } }
    const liqAt = 0.9 / LEV, pnl = i => A.mae[i] >= liqAt ? -USD : USD * LEV * A.ret[i];
    const s = Uint32Array.from(taken).sort((a, b) => A.xt[a] - A.xt[b]);
    let eq = 0, pk = 0, dd = 0, w = 0, a = 0, b = 0, liq = 0; const months = new Map();
    for (const i of s) {
      const p = pnl(i); if (A.mae[i] >= liqAt) liq++; eq += p; if (eq > pk) pk = eq; if (pk - eq > dd) dd = pk - eq; if (p > 0) w++;
      if (seg(i) === 0) a += p; else b += p;
      const d = new Date(A.xt[i] * MIN), mk = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; months.set(mk, (months.get(mk) || 0) + p);
    }
    const mv = [...months.values()];
    return { n: s.length, win: s.length ? w / s.length * 100 : 0, usd: eq, a, b, dd, liq, posMonths: mv.filter(x => x > 0).length, months: mv.length, monthly: [...months.entries()].sort() };
  }
  function stats(idx) {
    let n = 0, s = 0, an = 0, as = 0, bn = 0, bs = 0, w = 0, worst = 0;
    for (const i of idx) { const r = A.ret[i] * 100; n++; s += r; if (r > 0) w++; if (r < worst) worst = r; if (seg(i) === 0) { an++; as += r; } else { bn++; bs += r; } }
    return { n, sum: s, avg: n ? s / n : 0, win: n ? w / n * 100 : 0, worst, an, as, bn, bs, aavg: an ? as / an : 0, bavg: bn ? bs / bn : 0 };
  }

  // ---------- kural araması (öğrenme döneminde) ----------
  const NB = 10;
  function searchRules(idx) {
    const n = idx.length, bins = FEATS.map(() => new Uint8Array(n)), edges = [];
    for (let f = 0; f < FEATS.length; f++) {
      const g = FEATS[f][2], xs = [];
      for (let j = 0; j < n; j++) { const i = idx[j]; if (seg(i) === 0 && A.feat[i] >= 0) { const x = g(i); if (isFinite(x)) xs.push(x); } }
      xs.sort((a, b) => a - b);
      const e = []; for (let k = 1; k < NB; k++) e.push(xs.length ? xs[Math.min(xs.length - 1, Math.floor(k * xs.length / NB))] : 0);
      edges.push(e);
      const bf = bins[f];
      for (let j = 0; j < n; j++) { const i = idx[j]; const x = A.feat[i] >= 0 ? g(i) : NaN; if (!isFinite(x)) { bf[j] = 255; continue; } let k = 0; while (k < NB - 1 && x > e[k]) k++; bf[j] = k; }
    }
    // 2 boyutlu toplamlar: [segment][f1][f2][b1][b2] -> toplam getiri ve adet
    const F = FEATS.length, cell = (s, f1, f2, b1, b2) => ((((s * F + f1) * F + f2) * NB + b1) * NB + b2);
    const sum = new Float64Array(2 * F * F * NB * NB), cnt = new Uint32Array(2 * F * F * NB * NB);
    for (let j = 0; j < n; j++) {
      const i = idx[j], s = seg(i), r = A.ret[i] * 100;
      for (let f1 = 0; f1 < F; f1++) { const b1 = bins[f1][j]; if (b1 === 255) continue; for (let f2 = f1; f2 < F; f2++) { const b2 = bins[f2][j]; if (b2 === 255) continue; const c = cell(s, f1, f2, b1, b2); sum[c] += r; cnt[c]++; } }
    }
    const tA = stats(idx).an;
    const minN = Math.max(cfg.minTrades || 2000, Math.round(tA * (cfg.minShare || 0.01)));
    const ranges = []; for (let k = 1; k < NB; k++) { ranges.push([0, k - 1, '<=', k]); ranges.push([k, NB - 1, '>', k]); }
    const out = [];
    const box = (s, f1, f2, r1, r2) => { let S = 0, C = 0; for (let b1 = r1[0]; b1 <= r1[1]; b1++) for (let b2 = r2[0]; b2 <= r2[1]; b2++) { const c = cell(s, f1, f2, b1, b2); S += sum[c]; C += cnt[c]; } return [S, C]; };
    const desc = (f, r) => `${FEATS[f][0]} ${r[2]} ${f3(edges[f][r[3] - 1])}`;
    for (let f1 = 0; f1 < F; f1++) {
      for (const r1 of ranges) {
        // tek ölçü (f1, f1 köşegeni)
        { const [sa, ca] = box(0, f1, f1, r1, r1); if (ca >= minN && sa / ca > (cfg.minAvg || 0.02)) { const [sb, cb] = box(1, f1, f1, r1, r1); out.push({ rule: desc(f1, r1), parts: [[FEATS[f1][0], r1[2], edges[f1][r1[3] - 1]]], an: ca, as: sa, bn: cb, bs: sb }); } }
        for (let f2 = f1 + 1; f2 < F; f2++) for (const r2 of ranges) {
          const [sa, ca] = box(0, f1, f2, r1, r2); if (ca < minN || sa / ca <= (cfg.minAvg || 0.02)) continue;
          const [sb, cb] = box(1, f1, f2, r1, r2);
          out.push({ rule: desc(f1, r1) + ' VE ' + desc(f2, r2), parts: [[FEATS[f1][0], r1[2], edges[f1][r1[3] - 1]], [FEATS[f2][0], r2[2], edges[f2][r2[3] - 1]]], an: ca, as: sa, bn: cb, bs: sb });
        }
      }
    }
    out.sort((x, y) => y.as - x.as);
    // aynı işlemleri seçen kopyaları ve hiçbir şey elemeyen kuralları at
    const seen = new Set(), uniq = [];
    for (const r of out) { const key = r.an + '|' + r.as.toFixed(6); if (seen.has(key) || r.an >= tA * 0.98) continue; seen.add(key); uniq.push(r); }
    return uniq;
  }
  const featIdx = Object.fromEntries(FEATS.map((f, j) => [f[0], j]));
  const applyRule = (idx, parts) => idx.filter(i => { if (A.feat[i] < 0) return false; for (const [k, op, th] of parts) { const x = FEATS[featIdx[k]][2](i); if (!isFinite(x)) return false; if (op === '<=' ? !(x <= th) : !(x > th)) return false; } return true; });

  // ---------- çalıştır ----------
  const L = [];
  const P = s => L.push(s);
  P(`ARAŞTIRMA · ${cfg.tag || ''} · ${info.length} coin · ${iso(plan.start)} → ${iso(plan.end)} UTC · doğrulama başlangıcı ${iso(plan.cut)}`);
  P(`Maliyet: komisyon %0,05 + %0,05, gerçek funding. Bot taklidi: ${SLOTS} slot, ${USD} USD, kaldıraç ${LEV}.`);
  P(`Kurallar YALNIZCA öğrenme döneminde arandı; doğrulama sütunu kuralın hiç görmediği dönemdir.`);
  P('');
  P('ÇIKIŞ DENEMELERİ (filtresiz, her sinyal)');
  const csv = ['deneme,ad,kural,ogr_n,ogr_top,ogr_ort,dogr_n,dogr_top,dogr_ort,bot_alinan,bot_usd,bot_ogr_usd,bot_dogr_usd,bot_dusus_usd,bot_arti_ay,ay,likidasyon'];
  const cands = [];
  variants.forEach((vid, vi) => {
    const idx = byVar[vi], s = stats(idx), V = varDefs[vid] || { name: vid };
    const pf = portfolio(idx);
    P(`${vid} ${V.name || ''}: n=${s.n} öğr ort=${f3(s.aavg)}% (top ${f1(s.as)}) | doğr ort=${f3(s.bavg)}% (top ${f1(s.bs)}) | bot ${f2(pf.usd)} USD (öğr ${f2(pf.a)} / doğr ${f2(pf.b)}), düşüş ${f2(pf.dd)}, artı ay ${pf.posMonths}/${pf.months}`);
    csv.push([vid, V.name || '', 'filtresiz', s.an, f1(s.as), f3(s.aavg), s.bn, f1(s.bs), f3(s.bavg), pf.n, f2(pf.usd), f2(pf.a), f2(pf.b), f2(pf.dd), pf.posMonths, pf.months, pf.liq].join(','));
    let rules;
    if (Array.isArray(cfg.rules)) rules = cfg.rules.filter(r => !r.variant || r.variant === vid).map(r => ({ rule: r.rule, parts: r.parts, given: true }));
    else rules = searchRules(idx).slice(0, cfg.topPerVariant || 12);
    for (const r of rules) cands.push({ vid, vi, V, r });
  });
  // aday kurallar: bot taklidi ve ay ay
  P(''); P(Array.isArray(cfg.rules) ? 'VERİLEN KURALLAR' : 'ÖĞRENME DÖNEMİNDE BULUNAN EN İYİ KURALLAR (her deneme için ilk ' + (cfg.topPerVariant || 12) + ')');
  const rows = [];
  for (const c of cands) {
    const sel = applyRule(byVar[c.vi], c.r.parts), s = stats(sel), pf = portfolio(sel);
    rows.push({ c, s, pf });
    csv.push([c.vid, c.V.name || '', '"' + c.r.rule + '"', s.an, f1(s.as), f3(s.aavg), s.bn, f1(s.bs), f3(s.bavg), pf.n, f2(pf.usd), f2(pf.a), f2(pf.b), f2(pf.dd), pf.posMonths, pf.months, pf.liq].join(','));
  }
  rows.sort((x, y) => y.s.as - x.s.as);
  for (const { c, s, pf } of rows) P(`${c.vid} | ${c.r.rule} | öğr n=${s.an} ort=${f3(s.aavg)}% | doğr n=${s.bn} ort=${f3(s.bavg)}% top=${f1(s.bs)}% | bot ${f2(pf.usd)} USD (öğr ${f2(pf.a)} / doğr ${f2(pf.b)}) düşüş ${f2(pf.dd)} artı ay ${pf.posMonths}/${pf.months}`);
  // doğrulamada da artı olanlar
  const pass = rows.filter(x => x.s.bavg > 0 && x.pf.b > 0);
  P(''); P(`HER İKİ DÖNEMDE DE ARTI OLANLAR: ${pass.length}/${rows.length}`);
  for (const { c, s, pf } of pass.slice(0, 40)) {
    P(`${c.vid} | ${c.r.rule} | öğr ort=${f3(s.aavg)}% n=${s.an} | doğr ort=${f3(s.bavg)}% n=${s.bn} | bot öğr ${f2(pf.a)} / doğr ${f2(pf.b)} USD, düşüş ${f2(pf.dd)}, artı ay ${pf.posMonths}/${pf.months}`);
    P('   aylar: ' + pf.monthly.map(([k, v]) => `${k} ${v.toFixed(2)}`).join(' · '));
  }
  fs.writeFileSync(path.join(OUT, 'arastirma.txt'), L.join('\n'));
  fs.writeFileSync(path.join(OUT, 'arastirma.csv'), csv.join('\n'));
  fs.writeFileSync(path.join(OUT, 'adaylar.json'), JSON.stringify(rows.slice(0, 300).map(({ c, s, pf }) => ({ variant: c.vid, rule: c.r.rule, parts: c.r.parts, a: [s.an, s.aavg], b: [s.bn, s.bavg], bot: [pf.a, pf.b, pf.dd, pf.posMonths, pf.months] }))));
  fs.writeFileSync(path.join(OUT, 'durum.json'), JSON.stringify({ trades: N, coins: info.length, skipped: skipped.length, variants }, null, 1));
  console.log(`araştırma bitti: ${N} işlem, ${rows.length} kural`);
};
