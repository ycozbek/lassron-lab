// Funding arbitrajı portföy simülasyonu: spotta al + vadelide aynı miktarı açığa sat (fiyat yönünden bağımsız),
// funding pozitifken açığa satan taraf funding alır. Kurallar yalnızca geçmiş veriye bakar.
// Her 8 saatlik funding anında (T[k]) karar verilir, işlem 1 saat sonraki kapanış fiyatıyla yapılır (gecikme payı).
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SPY = 3 * 365; // yılda 8 saatlik dilim
module.exports = function arbReport(files, plan, RES) {
  const cfg = plan.cfg || {}, OUT = path.join(RES, cfg.tag || 'arbitraj');
  fs.mkdirSync(OUT, { recursive: true });
  const coins = [], D = []; let T0 = 0, H8 = 0, S = 0; const noSpot = [], skipped = []; let spotListed = 0;
  for (const jf of files.filter(f => /shard_\d+\.json$/.test(f)).sort()) {
    const m = JSON.parse(fs.readFileSync(jf, 'utf8')); if (m.error || m.kind !== 'arb') { if (m.error) skipped.push('parça hatası: ' + m.error.slice(0, 200)); continue; }
    T0 = m.T0; H8 = m.H8; S = m.S; spotListed = m.spotListed; noSpot.push(...m.noSpot); skipped.push(...m.skipped);
    const raw = zlib.gunzipSync(fs.readFileSync(jf.replace(/\.json$/, '.bin.gz')));
    const base = coins.length; m.coins.forEach(c => { coins.push(c); D.push({}); });
    for (const x of m.meta) D[base + x.c][x.k] = new Float32Array(raw.buffer.slice(raw.byteOffset + x.off, raw.byteOffset + x.off + x.len * 4));
  }
  const NC = coins.length;
  const tOf = k => T0 + k * H8;
  const kStart = Math.ceil((plan.start - T0) / H8), kCut = Math.ceil((plan.cut - T0) / H8);
  const mk = t => { const d = new Date(t); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  // birikimli toplamlar: ortalama funding ve spot hacmi
  const W = 9;
  const cf = D.map(A => { const c = new Float64Array(S + 1); for (let k = 0; k < S; k++) c[k + 1] = c[k] + (A.fund[k] || 0); return c; });
  const cq = D.map(A => { const c = new Float64Array(S + 1); for (let k = 0; k < S; k++) c[k + 1] = c[k] + (A.sq[k] || 0); return c; });
  const live = D.map(A => { const c = new Int32Array(S + 1); for (let k = 0; k < S; k++) c[k + 1] = c[k] + (A.pc[k] === A.pc[k] ? 1 : 0); return c; });
  const apr = (ci, k, w) => { const a = Math.max(0, k - w + 1); if (live[ci][k + 1] - live[ci][a] < w) return NaN; return (cf[ci][k + 1] - cf[ci][a]) / w * SPY * 100; };
  const vol = (ci, k) => { const a = Math.max(0, k - 8); return (cq[ci][k + 1] - cq[ci][a]) / 3; }; // son 3 günün günlük ortalaması (USDT)
  const symIdx = Object.fromEntries(coins.map((c, i) => [c.sym, i]));

  function sim(o) {
    const N = o.fixed ? o.fixed.length : o.N, Lf = o.Lf || 1, fs_ = (o.fs ?? 0.001) + (o.slip ?? 0.0005), ff_ = (o.ff ?? 0.0005) + (o.slip ?? 0.0005), w = o.W || W;
    const C0 = N * (1 + 1 / Lf); // her pozisyon 1 birim spot + 1/Lf birim vadeli teminatı
    const mon = new Map(), add = (k, v) => { const m = mk(tOf(k)); mon.set(m, (mon.get(m) || 0) + v); };
    const held = new Map(); // ci -> {k0, s0, p0, ref, lp, ls}
    const comp = { fund: 0, fee: 0, basis: 0, reb: 0 }, compV = { fund: 0, fee: 0, basis: 0, reb: 0 };
    let trades = 0, holdSlots = 0, util = 0, utilN = 0, rebal = 0, negSlots = 0;
    const per = {}; // coin bazında katkı
    const book = (k, key, v, ci) => { add(k, v); (k < kCut ? comp : compV)[key] += v; if (ci !== undefined) per[ci] = (per[ci] || 0) + v; };
    const log = o.log ? [] : null;
    const close = (ci, k, s1, p1) => {
      const h = held.get(ci), q = 1 / h.s0, bp0 = q * (s1 - h.s0) - q * (p1 - h.p0), bp = o.capBasis ? Math.max(-o.capBasis, Math.min(o.capBasis, bp0)) : bp0;
      if (log) log.push({ sym: coins[ci].sym, t0: tOf(h.k0), t1: tOf(k), prem0: h.p0 / h.s0 - 1, prem1: p1 / s1 - 1, basis: bp, fund: h.f || 0 });
      book(k, 'basis', bp, ci);
      book(k, 'fee', -(q * s1 * fs_ + q * p1 * ff_), ci);
      holdSlots += k - h.k0; held.delete(ci);
    };
    for (let k = kStart; k < S; k++) {
      const last = k === S - 1;
      // 1) funding ve teminat kontrolü (pozisyon k0'dan sonra açık)
      for (const [ci, h] of held) {
        const A = D[ci];
        if (k > h.k0) {
          const pc = A.pc[k] === A.pc[k] ? A.pc[k] : h.lp;
          const f = A.fund[k] * (1 / h.s0) * pc; if (f < 0) negSlots++;
          book(k, 'fund', f, ci); h.f = (h.f || 0) + f;
          if (A.ph[k] === A.ph[k] && A.ph[k] / h.ref - 1 >= 0.5 / Lf) { rebal++; book(k, 'reb', -0.002, ci); h.ref = A.ph[k]; }
        }
        if (A.pn[k] === A.pn[k]) h.lp = A.pn[k]; if (A.sn[k] === A.sn[k]) h.ls = A.sn[k];
      }
      // 2) çıkışlar
      for (const ci of [...held.keys()]) {
        const A = D[ci], h = held.get(ci);
        const gone = !(A.pn[k] === A.pn[k] && A.sn[k] === A.sn[k]);
        const a = apr(ci, k, w);
        if (last || gone || (!o.fixed && !(a >= o.exitAPR))) close(ci, k, gone ? h.ls : A.sn[k], gone ? h.lp : A.pn[k]);
      }
      if (last) break;
      // 3) girişler
      if (held.size < N) {
        const cand = [];
        if (o.fixed) { for (const s of o.fixed) { const ci = symIdx[s]; if (ci !== undefined && !held.has(ci) && D[ci].pn[k] === D[ci].pn[k] && D[ci].sn[k] === D[ci].sn[k]) cand.push([ci, 0]); } }
        else for (let ci = 0; ci < NC; ci++) {
          if (held.has(ci)) continue; const A = D[ci];
          if (!(A.pn[k] === A.pn[k] && A.sn[k] === A.sn[k] && A.pn[k] > 0 && A.sn[k] > 0)) continue;
          const a = apr(ci, k, w); if (!(a >= o.entryAPR)) continue;
          if (vol(ci, k) < o.volMin) continue;
          if (Math.abs(A.pn[k] / A.sn[k] - 1) > 0.02) continue;
          cand.push([ci, a]);
        }
        cand.sort((x, y) => y[1] - x[1]);
        for (const [ci] of cand) {
          if (held.size >= N) break;
          const A = D[ci], s0 = A.sn[k], p0 = A.pn[k];
          held.set(ci, { k0: k, s0, p0, ref: p0, lp: p0, ls: s0 }); trades++;
          book(k, 'fee', -(fs_ + (p0 / s0) * ff_), ci);
        }
      }
      util += held.size / N; utilN++;
    }
    // işlem olmayan aylar da 0 olarak sayılır (sermaye boşta bekliyor)
    for (let k = kStart; k < S; k++) { const m = mk(tOf(k)); if (!mon.has(m)) mon.set(m, 0); }
    const keys = [...mon.keys()].sort((a, b) => a - b), cutM = mk(plan.cut);
    const seg = ks => { const v = ks.map(m => mon.get(m) / C0 * 100); let eq = 0, pk = 0, dd = 0; for (const x of v) { eq += x; pk = Math.max(pk, eq); dd = Math.max(dd, pk - eq); } return { n: v.length, avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0, worst: v.length ? Math.min(...v) : 0, pos: v.filter(x => x > 0).length, dd }; };
    const top = Object.entries(per).sort((a, b) => b[1] - a[1]);
    return { a: seg(keys.filter(m => m < cutM)), b: seg(keys.filter(m => m >= cutM)), all: seg(keys), monthly: keys.map(m => [m, mon.get(m) / C0 * 100]), trades, holdDays: trades ? holdSlots / trades / 3 : 0, util: utilN ? util / utilN * 100 : 0, rebal, negSlots, comp, compV, C0, log, best: top.slice(0, 5).map(([ci, v]) => [coins[ci].sym, v / C0 * 100]), worstC: top.slice(-3).map(([ci, v]) => [coins[ci].sym, v / C0 * 100]) };
  }

  const f1 = x => isFinite(x) ? x.toFixed(1) : '—', f2 = x => isFinite(x) ? x.toFixed(2) : '—';
  const fmtSeg = s => `aylık ort %${f2(s.avg)} (yıllık ~%${f1(s.avg * 12)}), en kötü ay %${f2(s.worst)}, en büyük düşüş %${f2(s.dd)}, artı ay ${s.pos}/${s.n}`;
  const name = o => o.fixed ? `Sabit: ${o.fixed.join('+')} (hep açık)` : `En yüksek ${o.N} coin · giriş yıllık funding ≥ %${o.entryAPR} · çıkış < %${o.exitAPR} · spot hacim ≥ ${o.volMin / 1e6} milyon $/gün · vadeli teminat ${o.Lf}x${o.slip !== undefined && o.slip !== 0.0005 ? ` · kayma %${(o.slip * 100).toFixed(2)}` : ''}${o.W && o.W !== W ? ` · ortalama ${o.W / 3} gün` : ''}${o.capBasis ? ` · baz farkı ±%${o.capBasis * 100} ile sınırlı` : ''}`;
  const def = Object.assign({ N: 5, entryAPR: 20, exitAPR: 5, volMin: 20e6, Lf: 1 }, cfg.default || {});
  const L = [];
  const dt = t => new Date(t).toISOString().slice(0, 10);
  L.push(`FUNDING ARBİTRAJI · ${dt(plan.start)} → ${dt(plan.end)} · öğrenme < ${dt(plan.cut)} ≤ doğrulama`);
  L.push(`Spotu ve vadelisi olan ${NC} coin (spotu olmayan vadeli ${noSpot.length}, bu dönemde verisi olmayan ya da eşleşmeyen ${skipped.length}). Binance spot arşivinde ${spotListed} sembol.`);
  L.push(`Maliyet: spot %0,10 + vadeli %0,05 komisyon (normal kullanıcı, BNB indirimi yok) + her bacakta %0,05 kayma; açılış ve kapanışta 4 bacak.`);
  L.push(`Getiri: kullanılan toplam sermayeye göre (her pozisyon = 1 birim spot + 1/kaldıraç birim vadeli teminatı), bileşiksiz.`);
  L.push(`Karar: her 8 saatte bir, son 3 günün ortalama funding'ine göre; işlem 1 saat sonraki fiyattan.`, '');

  const show = (title, o) => {
    const r = sim(o);
    L.push(title + ' · ' + name(o));
    L.push(`  öğrenme  : ${fmtSeg(r.a)}`);
    L.push(`  doğrulama: ${fmtSeg(r.b)}`);
    const pc = c => `funding %${f1(c.fund / r.C0 * 100)}, komisyon+kayma %${f1(c.fee / r.C0 * 100)}, baz farkı %${f1(c.basis / r.C0 * 100)}, teminat düzeltme %${f1(c.reb / r.C0 * 100)}`;
    L.push(`  kaynak (öğrenme): ${pc(r.comp)}`);
    L.push(`  kaynak (doğrulama): ${pc(r.compV)}`);
    L.push(`  ${r.trades} pozisyon, ortalama ${f1(r.holdDays)} gün, slot doluluk %${f1(r.util)}, teminat düzeltme ${r.rebal} kez, eksi funding ödenen dilim ${r.negSlots}`);
    L.push(`  en çok kazandıran: ${r.best.map(([s, v]) => `${s} %${f1(v)}`).join(' · ')} · en çok kaybettiren: ${r.worstC.map(([s, v]) => `${s} %${f1(v)}`).join(' · ')}`);
    L.push('  aylık %: ' + r.monthly.map(([m, v]) => `${String(m).slice(0, 4)}-${String(m).slice(4)} ${v.toFixed(1)}`).join(' · '));
    L.push('');
    return r;
  };

  show('TABAN 1', { fixed: ['BTCUSDT'], Lf: 1 });
  show('TABAN 2', { fixed: ['BTCUSDT', 'ETHUSDT'], Lf: 1 });
  const rDef = show('ÖN KAYITLI VARSAYILAN', Object.assign({ log: true }, def));
  // Kontrol: baz farkından en çok kazandıran/kaybettiren pozisyonlar (veri hatası var mı?)
  const pl = rDef.log.slice().sort((x, y) => Math.abs(y.basis) - Math.abs(x.basis)).slice(0, 12);
  L.push('  KONTROL · baz farkı en büyük 12 pozisyon (pozisyon büyüklüğüne göre %, prim = vadeli/spot − 1):');
  for (const p of pl) L.push(`    ${p.sym} ${dt(p.t0)} → ${dt(p.t1)} · giriş primi %${(p.prem0 * 100).toFixed(2)} · çıkış primi %${(p.prem1 * 100).toFixed(2)} · baz %${(p.basis * 100).toFixed(2)} · funding %${(p.fund * 100).toFixed(2)}`);
  L.push('');
  show('VARSAYILAN, kayma %0,15', Object.assign({}, def, { slip: 0.0015 }));
  show('VARSAYILAN, vadeli teminat 3x', Object.assign({}, def, { Lf: 3 }));
  show('VARSAYILAN, ortalama 1 gün', Object.assign({}, def, { W: 3 }));
  show('VARSAYILAN, ortalama 7 gün', Object.assign({}, def, { W: 21 }));

  // Baz farkı aykırıları (coin göçü, spot/vadeli kopması, veri hatası) sonucu tek başına sürükleyebilir.
  // Gerçekçi kontrol: her pozisyonun baz kâr/zararı ±%2 ile sınırlı.
  show('VARSAYILAN, baz farkı sınırlı', Object.assign({}, def, { capBasis: 0.02 }));
  // Izgara: öğrenmeye göre sırala, doğrulamayı yanına yaz
  const csv = ['coin_sayisi,giris_yillik,cikis_yillik,hacim_milyon,teminat,ogr_aylik,ogr_en_kotu,ogr_dusus,ogr_arti,ogr_ay,dogr_aylik,dogr_en_kotu,dogr_dusus,dogr_arti,dogr_ay,pozisyon,ort_gun,doluluk,teminat_duzeltme'];
  const grid = [];
  for (const N of [1, 3, 5, 10, 20]) for (const entryAPR of [10, 20, 30, 50, 100]) for (const ex of ['0', 'half']) for (const volMin of [2e6, 20e6]) for (const Lf of [1, 3]) {
    const o = { N, entryAPR, exitAPR: ex === '0' ? 0 : entryAPR / 2, volMin, Lf }; const r = sim(o); grid.push([o, r]);
    csv.push([N, entryAPR, o.exitAPR, volMin / 1e6, Lf, f2(r.a.avg), f2(r.a.worst), f2(r.a.dd), r.a.pos, r.a.n, f2(r.b.avg), f2(r.b.worst), f2(r.b.dd), r.b.pos, r.b.n, r.trades, f1(r.holdDays), f1(r.util), r.rebal].join(','));
  }
  grid.sort((x, y) => y[1].a.avg - x[1].a.avg);
  // Ön kayıtlı seçim kuralı: 3 yıllık çalışmanın öğrenme döneminde en iyi ayar. Sınama döneminde de aynı ayar raporlanır.
  let pick = cfg.pick || grid[0][0];
  try { const f = path.join(process.cwd(), 'config', 'arb_pick.json'); if (fs.existsSync(f)) pick = JSON.parse(fs.readFileSync(f, 'utf8')).pick; } catch (e) { }
  const rP = show('SEÇİLEN (öğrenme döneminde en iyi ızgara ayarı)', Object.assign({ log: true }, pick));
  for (const p of rP.log.slice().sort((x, y) => Math.abs(y.basis) - Math.abs(x.basis)).slice(0, 6)) L.push(`    ${p.sym} ${dt(p.t0)} → ${dt(p.t1)} · giriş primi %${(p.prem0 * 100).toFixed(2)} · çıkış primi %${(p.prem1 * 100).toFixed(2)} · baz %${(p.basis * 100).toFixed(2)} · funding %${(p.fund * 100).toFixed(2)}`);
  L.push('');
  show('SEÇİLEN, baz farkı sınırlı', Object.assign({}, pick, { capBasis: 0.02 }));
  // ızgaranın baz sınırlı hali: öğrenmede en iyi 10'un doğrulaması
  const g2 = grid.slice(0, 10).map(([o]) => [o, sim(Object.assign({}, o, { capBasis: 0.02 }))]);
  L.push('IZGARA ilk 10, baz farkı ±%2 ile sınırlı:');
  for (const [o, r] of g2) L.push(`  ${name(o)} → öğr %${f2(r.a.avg)}/ay | doğr %${f2(r.b.avg)}/ay (artı ${r.b.pos}/${r.b.n})`);
  L.push('');
  L.push(`IZGARA (${grid.length} ayar) · öğrenme aylık ortalamasına göre ilk 25 · doğrulama yanında`);
  for (const [o, r] of grid.slice(0, 25)) L.push(`  ${name(o)}\n     öğr %${f2(r.a.avg)}/ay (düşüş %${f1(r.a.dd)}) | doğr %${f2(r.b.avg)}/ay (en kötü ay %${f2(r.b.worst)}, düşüş %${f1(r.b.dd)}, artı ${r.b.pos}/${r.b.n}) · ${r.trades} poz, ${f1(r.holdDays)} gün, doluluk %${f1(r.util)}`);
  const persist = grid.slice(0, 25).filter(([, r]) => r.b.avg > 0).length;
  L.push(`  ilk 25'in ${persist} tanesi doğrulamada da artı.`, '');
  L.push('Spotu olmayan için atlanan vadeli örnekleri: ' + noSpot.slice(0, 40).join(', '));
  if (skipped.length) L.push('Dönemde verisi olmayan / eşleşmeyen: ' + skipped.slice(0, 30).join(' | '));
  fs.writeFileSync(path.join(OUT, 'arbitraj.txt'), L.join('\n'));
  fs.writeFileSync(path.join(OUT, 'arbitraj.csv'), csv.join('\n'));
  fs.writeFileSync(path.join(OUT, 'durum.json'), JSON.stringify({ coins: NC, noSpot: noSpot.length, skipped: skipped.length, start: plan.start, end: plan.end, cut: plan.cut }, null, 1));
  console.log('arbitraj raporu yazıldı: ' + NC + ' coin');
};
