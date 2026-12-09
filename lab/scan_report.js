// Tarama raporu: kombinasyonlar YALNIZCA öğrenme döneminde (ilk 2 yıl) sıralanır, doğrulama yılı ayrı gösterilir.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { META } = require('./scan.js');

module.exports = function report(files, plan, RES) {
  const OUT = path.join(RES, plan.cfg.tag || 'tarama');
  fs.mkdirSync(OUT, { recursive: true });
  const { TFS, ENTRIES, FILTERS, EXITS, DIRS, NE, NF, NX, ND, NC } = META;
  let acc = null, M = 0; const coinRows = [], coins = [], skipped = [], errors = [];
  for (const jf of files.filter(f => /shard_\d+\.json$/.test(f)).sort()) {
    const m = JSON.parse(fs.readFileSync(jf, 'utf8'));
    if (m.error) { errors.push(`parça ${m.shard}: ${String(m.error).slice(0, 300)}`); continue; }
    const raw = zlib.gunzipSync(fs.readFileSync(jf.replace(/\.json$/, '.bin.gz')));
    const a = new Float64Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + m.accBytes));
    if (!acc) { acc = new Float64Array(a.length); M = m.M; }
    for (let i = 0; i < a.length; i++) acc[i] += a[i];
    const cb = new Float32Array(raw.buffer.slice(raw.byteOffset + m.accBytes, raw.byteOffset + raw.length));
    m.coins.forEach((s, i) => { coins.push(s); coinRows.push(cb.subarray(i * NC * 4, (i + 1) * NC * 4)); });
    m.skipped.forEach(s => skipped.push(s));
  }
  if (!acc) { fs.writeFileSync(path.join(OUT, 'tarama.txt'), 'Sonuç yok\n' + errors.join('\n')); return; }
  const d0 = new Date(plan.start), cutD = new Date(plan.cut);
  const cutM = (cutD.getUTCFullYear() - d0.getUTCFullYear()) * 12 + cutD.getUTCMonth() - d0.getUTCMonth();
  const desc = c => { let r = c; const dd = r % ND; r = (r - dd) / ND; const x = r % NX; r = (r - x) / NX; const f = r % NF; r = (r - f) / NF; const e = r % NE; const t = (r - e) / NE; return { t, e, f, x, dd, name: `${TFS[t]} | ${ENTRIES[e]} | ${FILTERS[f]} | ${EXITS[x]} | ${DIRS[dd]}` }; };
  function seg(c, from, to) {
    let n = 0, s = 0, s2 = 0, w = 0, gp = 0, gl = 0, bars = 0, pos = 0, months = 0;
    for (let m = from; m < to; m++) { const o = (c * M + m) * 7; const nn = acc[o]; if (!nn) continue; n += nn; s += acc[o + 1]; s2 += acc[o + 2]; w += acc[o + 3]; gp += acc[o + 4]; gl += acc[o + 5]; bars += acc[o + 6]; months++; if (acc[o + 1] > 0) pos++; }
    const mean = n ? s / n : 0, sd = n > 1 ? Math.sqrt(Math.max(0, s2 / n - mean * mean)) : 0;
    return { n, sum: s, mean, t: sd > 0 ? mean / sd * Math.sqrt(n) : 0, win: n ? w / n * 100 : 0, pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0), bars: n ? bars / n : 0, pos, months };
  }
  const rows = [];
  for (let c = 0; c < NC; c++) {
    const a = seg(c, 0, cutM), b = seg(c, cutM, M);
    let cp = 0, cn = 0; for (const r of coinRows) { if (r[c * 4] >= 5) { cn++; if (r[c * 4 + 1] > 0) cp++; } }
    rows.push({ c, ...desc(c), a, b, coinPos: cn ? cp / cn * 100 : 0, coinN: cn });
  }
  const f2 = x => isFinite(x) ? x.toFixed(2) : '∞', f3 = x => isFinite(x) ? x.toFixed(3) : '—';
  const L = [];
  L.push(`GENİŞ TARAMA · ${coins.length} coin (listeden çıkmışlar dahil) · ${new Date(plan.start).toISOString().slice(0, 10)} → ${new Date(plan.end).toISOString().slice(0, 10)}`);
  L.push(`Öğrenme: ilk 2 yıl (${cutM} ay) · Doğrulama: son yıl (${M - cutM} ay) · ${NC} kombinasyon · komisyon %0,05 (hedef limitse %0,02) + funding`);
  L.push('Sıralama SADECE öğrenme dönemine göre: t = ortalama / standart sapma x √işlem (tesadüf olmama gücü). Doğrulama sütunları seçimde kullanılmadı.');
  L.push('');
  const cand = rows.filter(r => r.a.n >= 300 && r.a.mean > 0).sort((x, y) => y.a.t - x.a.t);
  const show = (title, list) => {
    L.push(title);
    for (const r of list) L.push(`${r.name}\n    öğrenme: ${r.a.n} işlem ort ${f3(r.a.mean)}% t=${f2(r.a.t)} PF ${f2(r.a.pf)} kazanan %${r.a.win.toFixed(0)} artı ay ${r.a.pos}/${r.a.months} coinlerin %${r.coinPos.toFixed(0)}'i artı · ort. süre ${r.a.bars.toFixed(1)} mum\n    DOĞRULAMA: ${r.b.n} işlem ort ${f3(r.b.mean)}% t=${f2(r.b.t)} PF ${f2(r.b.pf)} artı ay ${r.b.pos}/${r.b.months}`);
    L.push('');
  };
  show(`ÖĞRENMEDE EN GÜÇLÜ 40 KOMBİNASYON (öğrenmede artı olan ${cand.length} kombinasyondan)`, cand.slice(0, 40));
  const top = cand.slice(0, 40), ok = top.filter(r => r.b.mean > 0).length;
  L.push(`Bu 40'ın doğrulamada artı kalan sayısı: ${ok}/40`);
  L.push('');
  for (let t = 0; t < TFS.length; t++) show(`${TFS[t]} İÇİN İLK 10`, cand.filter(r => r.t === t).slice(0, 10));
  fs.writeFileSync(path.join(OUT, 'tarama.txt'), L.join('\n'));
  const csv = ['zaman,giris,filtre,cikis,yon,ogr_n,ogr_ort,ogr_t,ogr_pf,ogr_kazanan,ogr_arti_ay,ogr_ay,ogr_sure,coin_arti_yuzde,dogr_n,dogr_ort,dogr_t,dogr_pf,dogr_arti_ay,dogr_ay'];
  for (const r of rows) csv.push([TFS[r.t], `"${ENTRIES[r.e]}"`, `"${FILTERS[r.f]}"`, `"${EXITS[r.x]}"`, DIRS[r.dd], r.a.n, f3(r.a.mean), f2(r.a.t), f2(r.a.pf), r.a.win.toFixed(1), r.a.pos, r.a.months, r.a.bars.toFixed(1), r.coinPos.toFixed(1), r.b.n, f3(r.b.mean), f2(r.b.t), f2(r.b.pf), r.b.pos, r.b.months].join(','));
  fs.writeFileSync(path.join(OUT, 'tarama.csv'), csv.join('\n'));
  // aylık seriler (sonraki adımda bot taklidi ve kaldıraç tablosu için)
  const monthly = zlib.gzipSync(Buffer.from(acc.buffer));
  fs.writeFileSync(path.join(OUT, 'aylik.bin.gz'), monthly);
  fs.writeFileSync(path.join(OUT, 'durum.json'), JSON.stringify({ coins: coins.length, skipped: skipped.length, errors, M, cutM, NC }, null, 1));
  console.log(`tarama raporu: ${coins.length} coin, ${cand.length} aday`);
};
