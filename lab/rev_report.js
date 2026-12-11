// Ters işlem portföyü: her gün 00:00 UTC'de 24 saatte en çok yükselen N coini vadelide short, en çok düşen N coini long.
// Her günün grubu sermayenin 1/H'sini kullanır (H gün tutulur, gruplar üst üste biner). Komisyon %0,05 + kayma %0,05, her yön.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const DAY = 86400000;

module.exports = function revReport(files, plan, RES) {
  const cfg = plan.cfg || {}, OUT = path.join(RES, cfg.tag || 'ters');
  fs.mkdirSync(OUT, { recursive: true });
  let D0 = 0, ND = 0, NF = 0, HS = [], SLS = [], PER_H = 0, HDR = 5; const coins = [], skipped = []; let gapDrop = 0;
  const chunks = [];
  for (const jf of files.filter(f => /shard_\d+\.json$/.test(f)).sort()) {
    const m = JSON.parse(fs.readFileSync(jf, 'utf8')); if (m.error || m.kind !== 'rev') { if (m.error) skipped.push('parça hatası: ' + m.error.slice(0, 200)); continue; }
    ({ D0, ND, NF, HS, SLS, PER_H } = m); HDR = m.HDR || 5; gapDrop += m.gapDrop; skipped.push(...m.skipped);
    const raw = zlib.gunzipSync(fs.readFileSync(jf.replace(/\.json$/, '.bin.gz')));
    const A = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const base = coins.length; m.coins.forEach(c => coins.push(c.sym));
    for (let i = 0; i < m.n; i++) { const r = A.subarray(i * NF, (i + 1) * NF); r[0] += base; chunks.push(r); }
  }
  const byDay = Array.from({ length: ND }, () => []);
  for (const r of chunks) byDay[r[1]].push(r);
  const kCut = Math.ceil((plan.cut - D0) / DAY);
  const mk = t => { const d = new Date(t); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  const COST = 2 * (0.0005 + 0.0005);

  function sim(o) {
    const hi = HS.indexOf(o.H), base = HDR + hi * PER_H, Lf = o.Lf || 1, ageMin = o.ageMin ?? 30;
    const slots = o.side === 'both' ? 2 * o.N : o.N;
    const mon = new Map(); for (let k = 0; k < ND; k++) { const m = mk(D0 + (k + o.H) * DAY); if (!mon.has(m)) mon.set(m, 0); }
    const comp = [{ short: 0, long: 0, fund: 0, fee: 0 }, { short: 0, long: 0, fund: 0, fee: 0 }];
    const worst = []; let liq = 0, n = 0, short_days = 0, wins = 0; const daily = [];
    for (let k = 0; k < ND; k++) {
      const c = byDay[k].filter(r => r[3] >= o.volMin && r[4] >= ageMin && r[base] === r[base]);
      const g = c.filter(r => r[2] > 0).sort((a, b) => b[2] - a[2]).slice(0, o.N);
      const l = c.filter(r => r[2] < 0).sort((a, b) => a[2] - b[2]).slice(0, o.N);
      const legs = [];
      if (o.side !== 'long') for (const r of g) legs.push([r, -1]);
      if (o.side !== 'short') for (const r of l) legs.push([r, 1]);
      if (legs.length < slots) short_days++;
      let day = 0; const p = k < kCut ? 0 : 1;
      for (const [r, d] of legs) {
        const gross = o.sl >= 0 ? r[base + 5 + (d === 1 ? 0 : SLS.length) + o.sl] : r[base + (d === 1 ? 0 : 1)];
        const mae = r[base + (d === 1 ? 2 : 3)], fund = d === 1 ? -r[base + 4] : r[base + 4];
        let ret = (gross + fund - COST) * Lf;
        const stopFirst = o.sl >= 0 && SLS[o.sl] * Lf < 0.9;
        if (!stopFirst && mae * Lf >= 0.9) { ret = -1; liq++; }
        ret = Math.max(-1, ret);
        const w = 1 / slots / o.H; day += ret * w; n++; if (ret > 0) wins++;
        comp[p][d === 1 ? 'long' : 'short'] += gross * Lf * w; comp[p].fund += fund * Lf * w; comp[p].fee -= COST * Lf * w;
        worst.push([ret, coins[r[0]], k, r[2], d]);
      }
      const m = mk(D0 + (k + o.H) * DAY); mon.set(m, mon.get(m) + day * 100); daily.push(day * 100);
    }
    const cutM = mk(plan.cut), keys = [...mon.keys()].sort((a, b) => a - b);
    const seg = ks => { const v = ks.map(m => mon.get(m)); let eq = 0, pk = 0, dd = 0; for (const x of v) { eq += x; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); } return { n: v.length, avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0, worst: v.length ? Math.min(...v) : 0, best: v.length ? Math.max(...v) : 0, pos: v.filter(x => x > 0).length, dd }; };
    worst.sort((a, b) => a[0] - b[0]);
    return { a: seg(keys.filter(m => m < cutM)), b: seg(keys.filter(m => m >= cutM)), monthly: keys.map(m => [m, mon.get(m)]), comp, liq, n, wins, short_days, worstDay: Math.min(...daily), worst: worst.slice(0, 6) };
  }

  const f2 = x => isFinite(x) ? x.toFixed(2) : '—', f1 = x => isFinite(x) ? x.toFixed(1) : '—';
  const dt = k => new Date(D0 + k * DAY).toISOString().slice(0, 10);
  const SIDE = { both: 'yükselen short + düşen long', short: 'sadece yükselen short', long: 'sadece düşen long' };
  const name = o => `${o.N} coin · ${o.H} gün tut · ${o.sl >= 0 ? 'stop %' + SLS[o.sl] * 100 : 'stop yok'} · hacim ≥ ${o.volMin / 1e6} milyon $ · ${SIDE[o.side]}${(o.Lf || 1) > 1 ? ' · kaldıraç ' + o.Lf + 'x' : ''}`;
  const fseg = s => `aylık ort %${f2(s.avg)}, en kötü ay %${f2(s.worst)}, en iyi ay %${f2(s.best)}, en büyük düşüş %${f1(s.dd)}, artı ay ${s.pos}/${s.n}`;
  const L = [];
  L.push(`GÜNÜN YÜKSELEN/DÜŞENLERİNE TERS İŞLEM · ${new Date(plan.start).toISOString().slice(0, 10)} → ${new Date(plan.end).toISOString().slice(0, 10)} · öğrenme < ${new Date(plan.cut).toISOString().slice(0, 10)} ≤ doğrulama`);
  L.push(`${coins.length} vadeli coin, ${chunks.length} aday coin-gün (|24s değişim| ≥ %2). Kopukluk nedeniyle atlanan ${gapDrop}. Karar her gün 00:00 UTC (TR 03:00), giriş aynı anda açılan mumun açılış fiyatı.`);
  L.push(`Maliyet: her yönde %0,05 komisyon + %0,05 kayma (gidiş-dönüş %0,20). Funding gerçek. Coin en az 30 günlük. Getiri sermayenin yüzdesi, bileşiksiz.`, '');
  const show = (title, o) => {
    const r = sim(o);
    L.push(`${title} · ${name(o)}`);
    L.push(`  öğrenme  : ${fseg(r.a)}`);
    L.push(`  doğrulama: ${fseg(r.b)}`);
    for (const [p, nm] of [[0, 'öğrenme'], [1, 'doğrulama']]) { const c = r.comp[p]; L.push(`  kaynak (${nm}): short fiyat %${f1(c.short * 100)}, long fiyat %${f1(c.long * 100)}, funding %${f1(c.fund * 100)}, komisyon+kayma %${f1(c.fee * 100)}`); }
    L.push(`  ${r.n} işlem, kazanan %${f1(r.wins / r.n * 100)}, likidasyon ${r.liq}, eksik dolu gün ${r.short_days}, en kötü gün %${f2(r.worstDay)}`);
    L.push(`  en kötü işlemler: ${r.worst.map(([x, s, k, r24, d]) => `${s} ${dt(k)} ${d === 1 ? 'long' : 'short'} (24s %${(r24 * 100).toFixed(0)}) → %${(x * 100).toFixed(0)}`).join(' · ')}`);
    L.push('  aylık %: ' + r.monthly.map(([m, v]) => `${String(m).slice(2, 4)}-${String(m).slice(4)} ${v.toFixed(1)}`).join(' · '));
    L.push('');
    return r;
  };
  const def = Object.assign({ N: 3, H: 1, sl: -1, volMin: 20e6, side: 'both', Lf: 1 }, cfg.default || {});
  show('ÖN KAYITLI VARSAYILAN', def);
  show('VARSAYILAN, sadece short tarafı', Object.assign({}, def, { side: 'short' }));
  show('VARSAYILAN, sadece long tarafı', Object.assign({}, def, { side: 'long' }));
  show('VARSAYILAN, stop %20', Object.assign({}, def, { sl: SLS.indexOf(0.2) }));
  for (const Lf of [2, 3]) show(`VARSAYILAN, kaldıraç ${Lf}x`, Object.assign({}, def, { Lf }));

  const grid = [], csv = ['coin,gun,stop,hacim_milyon,yon,ogr_aylik,ogr_en_kotu,ogr_dusus,ogr_arti,ogr_ay,dogr_aylik,dogr_en_kotu,dogr_dusus,dogr_arti,dogr_ay,islem,likidasyon'];
  for (const N of [3, 5, 10]) for (const Hd of HS) for (const sl of [-1, 0, 1, 2]) for (const volMin of [5e6, 20e6]) for (const side of ['both', 'short', 'long']) {
    const o = { N, H: Hd, sl, volMin, side, Lf: 1 }; const r = sim(o); grid.push([o, r]);
    csv.push([N, Hd, sl >= 0 ? SLS[sl] : 0, volMin / 1e6, side, f2(r.a.avg), f2(r.a.worst), f2(r.a.dd), r.a.pos, r.a.n, f2(r.b.avg), f2(r.b.worst), f2(r.b.dd), r.b.pos, r.b.n, r.n, r.liq].join(','));
  }
  grid.sort((x, y) => y[1].a.avg - x[1].a.avg);
  let pick = grid[0][0];
  try { const f = path.join(process.cwd(), 'config', 'rev_pick.json'); if (fs.existsSync(f)) pick = Object.assign({ Lf: 1 }, JSON.parse(fs.readFileSync(f, 'utf8')).pick); } catch (e) { }
  show('SEÇİLEN (3 yıllık çalışmanın öğrenme döneminde en iyi)', pick);
  L.push(`IZGARA (${grid.length} ayar, kaldıraç 1) · öğrenme aylık ortalamasına göre ilk 20, doğrulama yanında`);
  for (const [o, r] of grid.slice(0, 20)) L.push(`  ${name(o)} → öğr %${f2(r.a.avg)}/ay (düşüş %${f1(r.a.dd)}) | doğr %${f2(r.b.avg)}/ay (en kötü ay %${f2(r.b.worst)}, düşüş %${f1(r.b.dd)}, artı ${r.b.pos}/${r.b.n})`);
  const pos = grid.filter(([, r]) => r.a.avg > 0), both = pos.filter(([, r]) => r.b.avg > 0);
  L.push(`  öğrenmede artı ${pos.length}/${grid.length}, bunların ${both.length} tanesi doğrulamada da artı.`, '');
  if (skipped.length) L.push('Atlanan: ' + skipped.slice(0, 20).join(' | '));
  fs.writeFileSync(path.join(OUT, 'ters.txt'), L.join('\n'));
  fs.writeFileSync(path.join(OUT, 'ters.csv'), csv.join('\n'));
  fs.writeFileSync(path.join(OUT, 'durum.json'), JSON.stringify({ coins: coins.length, recs: chunks.length, start: plan.start, end: plan.end, cut: plan.cut }, null, 1));
  // Kasa yönetimi: seçili ayarların günlük seçimlerini işlem listesine çevirip aynı kasa kurallarıyla dene
  if (cfg.mm && HDR >= 6) {
    const MMC = [
      { name: '1d · 3 yükselen short + 3 düşen long · 1 gün · stop yok · hacim 20M', N: 3, H: 1, sl: -1, volMin: 20e6, side: 'both' },
      { name: '1d · 3 yükselen short + 3 düşen long · 1 gün · stop %20 · hacim 20M', N: 3, H: 1, sl: SLS.indexOf(0.2), volMin: 20e6, side: 'both' },
      { name: '1d · sadece 3 yükselen short · 1 gün · stop %20 · hacim 20M', N: 3, H: 1, sl: SLS.indexOf(0.2), volMin: 20e6, side: 'short' },
      { name: '1d · sadece 3 düşen long · 1 gün · stop %20 · hacim 5M', N: 3, H: 1, sl: SLS.indexOf(0.2), volMin: 5e6, side: 'long' },
      { name: '1d · sadece 5 düşen long · 2 gün · stop %10 · hacim 5M', N: 5, H: 2, sl: SLS.indexOf(0.1), volMin: 5e6, side: 'long' }
    ];
    const T = { coin: [], v: [], side: [], et: [], xt: [], ret: [], mae: [], atrp: [], vol: [], age: [] };
    MMC.forEach((o, vi) => {
      const hi = HS.indexOf(o.H), base = HDR + hi * PER_H;
      for (let k = 0; k < ND; k++) {
        const c = byDay[k].filter(r => r[3] >= o.volMin && r[4] >= 30 && r[base] === r[base] && r[5] === r[5]);
        const legs = [];
        if (o.side !== 'long') for (const r of c.filter(r => r[2] > 0).sort((a, b) => b[2] - a[2]).slice(0, o.N)) legs.push([r, -1]);
        if (o.side !== 'short') for (const r of c.filter(r => r[2] < 0).sort((a, b) => a[2] - b[2]).slice(0, o.N)) legs.push([r, 1]);
        for (const [r, d] of legs) {
          const gross = o.sl >= 0 ? r[base + 5 + (d === 1 ? 0 : SLS.length) + o.sl] : r[base + (d === 1 ? 0 : 1)];
          const fund = d === 1 ? -r[base + 4] : r[base + 4], mae = o.sl >= 0 ? Math.min(r[base + (d === 1 ? 2 : 3)], SLS[o.sl] + 0.05) : r[base + (d === 1 ? 2 : 3)];
          const et = (D0 + k * DAY) / 60000;
          T.coin.push(r[0]); T.v.push(vi); T.side.push(d); T.et.push(et); T.xt.push(et + o.H * 1440); T.ret.push(gross + fund - COST); T.mae.push(mae); T.atrp.push(r[5]); T.vol.push(r[3]); T.age.push(r[4]);
        }
      }
    });
    const A = { coin: Uint32Array.from(T.coin), v: Uint8Array.from(T.v), side: Int8Array.from(T.side), et: Uint32Array.from(T.et), xt: Uint32Array.from(T.xt), ret: Float32Array.from(T.ret), mae: Float32Array.from(T.mae), atrp: Float32Array.from(T.atrp), vol: Float32Array.from(T.vol), age: Float32Array.from(T.age) };
    require('./mm_report.js').core(A, A.ret.length, MMC.map(o => o.name), coins, [], Object.assign({}, plan, { cfg: Object.assign({}, cfg, { tag: (cfg.tag || 'ters') + '_kasa', pickFile: 'mm_pick_rev.json' }) }), RES);
  }
  console.log('ters işlem raporu yazıldı: ' + coins.length + ' coin, ' + chunks.length + ' kayıt');
};
