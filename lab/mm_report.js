// Kasa yönetimi simülatörü: işlem listesini (giriş/çıkış zamanı, getiri, en kötü ters hareket, ATR%) bileşik bir kasaya uygular.
// Kurallar: en fazla K açık işlem, eşit pay ya da oynaklığa göre büyüklük, günlük zarar limiti, düşüş freni, aynı yön sınırı.
// Aynı anda gelen sinyallerin sırası rastgele (gerçekte webhook sırası belirsiz); her kural birçok rastgele sırayla denenir.
// Mum içinde kapanan işlemin slotu aynı mumun açılışında yeniden kullanılmaz (geleceğe bakma yok).
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const RULES = [
  { id: 'R0', name: 'Senin bot: 3 işlem, kasanın 1/3\'ü, kaldıraç 1', K: 3, mode: 'eq' },
  { id: 'R1', name: '3 işlem, oynaklığa göre büyüklük: günlük 1 ATR hareket kasanın %2\'si', K: 3, mode: 'risk', r: 0.02 },
  { id: 'R2', name: 'R1 + günlük %3 zarar limiti', K: 3, mode: 'risk', r: 0.02, day: 0.03 },
  { id: 'R3', name: 'R2 + kasa zirveden %15 düşünce yarım boyut', K: 3, mode: 'risk', r: 0.02, day: 0.03, dd: 0.15 },
  { id: 'R4', name: 'R3 + aynı yönde en fazla 2 işlem', K: 3, mode: 'risk', r: 0.02, day: 0.03, dd: 0.15, same: 2 },
  { id: 'R5', name: 'R4, risk %1', K: 3, mode: 'risk', r: 0.01, day: 0.03, dd: 0.15, same: 2 },
  { id: 'R6', name: 'R4, risk %3', K: 3, mode: 'risk', r: 0.03, day: 0.03, dd: 0.15, same: 2 },
  { id: 'R7', name: '10 işlem, risk %1, günlük limit, düşüş freni, aynı yönde en fazla 7', K: 10, mode: 'risk', r: 0.01, day: 0.03, dd: 0.15, same: 7 },
  { id: 'R8', name: '10 işlem, kasanın 1/10\'u, kaldıraç 1', K: 10, mode: 'eq' }
];
const LCAP = 3, SEEDS = 10, VOLMIN = 10e6, AGEMIN = 30;
let DAYF = 1;

module.exports = function mmReport(files, plan, RES) {
  const cfg = plan.cfg || {}, OUT = path.join(RES, cfg.tag || 'kasa');
  fs.mkdirSync(OUT, { recursive: true });
  const parts = []; let N = 0, variants = null; const coins = [], skipped = [];
  for (const jf of files.filter(f => /shard_\d+\.json$/.test(f)).sort()) {
    const m = JSON.parse(fs.readFileSync(jf, 'utf8')); if (m.error || m.kind !== 'trades') { if (m.error) skipped.push('parça hatası: ' + m.error.slice(0, 200)); continue; }
    const raw = zlib.gunzipSync(fs.readFileSync(jf.replace(/\.json$/, '.bin.gz')));
    const col = {}; for (const c of m.meta) { const Tp = globalThis[c.type]; col[c.name] = new Tp(raw.buffer.slice(raw.byteOffset + c.off, raw.byteOffset + c.off + c.len * Tp.BYTES_PER_ELEMENT)); }
    parts.push({ m, col, base: coins.length }); coins.push(...m.coins); N += m.n; variants = m.variantNames || m.variants; skipped.push(...(m.skipped || []));
  }
  const A = { coin: new Uint32Array(N), v: new Uint8Array(N), side: new Int8Array(N), et: new Uint32Array(N), xt: new Uint32Array(N), ret: new Float32Array(N), mae: new Float32Array(N), atrp: new Float32Array(N), vol: new Float32Array(N), age: new Float32Array(N) };
  { let off = 0; for (const { m, col, base } of parts) { for (const k of Object.keys(A)) A[k].set(col[k], off); for (let i = 0; i < m.n; i++) A.coin[off + i] += base; off += m.n; } }
  return core(A, N, variants, coins, skipped, plan, RES);
};
function core(A, N, variants, coins, skipped, plan, RES) {
  const cfg = plan.cfg || {}, OUT = path.join(RES, cfg.tag || 'kasa');
  fs.mkdirSync(OUT, { recursive: true });
  const startM = Math.floor(plan.start / 60000), cutM = Math.floor(plan.cut / 60000), endM = Math.floor(plan.end / 60000);
  const monthOf = m => { const d = new Date(m * 60000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
  const mStart = monthOf(startM), mCut = monthOf(cutM), mEnd = monthOf(endM);
  const mul = a => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

  // Bir sıralama + kural → aylık kasa getirileri
  function run(ord, R) {
    let E = 1, peak = 1, dayKey = -1, dayStart = 1, liq = 0, taken = 0, skipDay = 0, skipSlot = 0;
    const open = []; // {xt, pnl, side} xt'ye göre sıralı tutulmaz; küçük dizi
    const monEq = new Float64Array(mEnd - mStart + 2).fill(NaN); let curM = mStart; monEq[0] = 1;
    const realize = upto => { // xt < upto olanları xt sırasıyla gerçekleştir
      for (;;) {
        let j = -1; for (let q = 0; q < open.length; q++) if (open[q].xt < upto && (j < 0 || open[q].xt < open[j].xt)) j = q;
        if (j < 0) break;
        const p = open[j]; open.splice(j, 1);
        const mo = monthOf(p.xt); while (curM < mo) { curM++; if (curM - mStart < monEq.length) monEq[curM - mStart] = E; }
        E += p.pnl; if (E < 1e-9) E = 1e-9; if (E > peak) peak = E;
      }
    };
    for (const i of ord) {
      const et = A.et[i]; realize(et);
      const dk = Math.floor(et / 1440); if (dk !== dayKey) { dayKey = dk; dayStart = E; }
      if (R.day && (dayStart - E) / dayStart >= R.day) { skipDay++; continue; }
      if (open.length >= R.K) { skipSlot++; continue; }
      if (R.same && open.filter(p => p.side === A.side[i]).length >= R.same) { skipSlot++; continue; }
      const margin = E / R.K; let notional = R.mode === 'eq' ? margin : Math.min(E * R.r / Math.max(A.atrp[i] * DAYF, 1e-3), margin * LCAP);
      if (R.dd && E < peak * (1 - R.dd)) notional *= 0.5;
      const lev = notional / margin;
      let pnl = notional * A.ret[i]; if (A.mae[i] * lev >= 0.9) { pnl = -margin; liq++; }
      pnl = Math.max(-margin, pnl);
      open.push({ xt: A.xt[i], pnl, side: A.side[i] }); taken++;
    }
    realize(Infinity); while (curM < mEnd + 1) { curM++; if (curM - mStart < monEq.length) monEq[curM - mStart] = E; }
    // aylık getiriler
    const rets = []; for (let k = 1; k < monEq.length; k++) if (monEq[k] === monEq[k] && monEq[k - 1] === monEq[k - 1]) rets.push([mStart + k - 1, monEq[k] / monEq[k - 1] - 1]);
    const seg = rs => { let eq = 1, pk = 1, dd = 0; for (const [, x] of rs) { eq *= 1 + x; pk = Math.max(pk, eq); dd = Math.max(dd, 1 - eq / pk); } const n = rs.length; return { n, geo: n ? Math.pow(eq, 1 / n) - 1 : 0, mult: eq, worst: n ? Math.min(...rs.map(r => r[1])) : 0, pos: rs.filter(r => r[1] > 0).length, dd }; };
    return { a: seg(rets.filter(r => r[0] < mCut)), b: seg(rets.filter(r => r[0] >= mCut)), rets, liq, taken, skipDay, skipSlot };
  }
  const med = a => { const s = a.slice().sort((x, y) => x - y); return s[Math.floor((s.length - 1) / 2)]; };
  const pct = x => (x * 100).toFixed(1);
  const L = [], csv = ['varyant,kural,ogr_aylik_med,ogr_kotu10,ogr_dusus_med,ogr_carpan_med,ogr_kotu_ay_med,dogr_aylik_med,dogr_kotu10,dogr_dusus_med,dogr_carpan_med,dogr_kotu_ay_med,dogr_arti_ay_med,dogr_ay,likidasyon_med,alinan_med'];
  const dt = m => new Date(m * 60000).toISOString().slice(0, 10);
  L.push(`KASA YÖNETİMİ · ${dt(startM)} → ${dt(endM)} · öğrenme < ${dt(cutM)} ≤ doğrulama`);
  L.push(`${N} işlem, ${coins.length} coin. Filtre: 30 günlük günlük hacim ≥ ${VOLMIN / 1e6} milyon $, coin ≥ ${AGEMIN} gün. Kasa bileşik; aylık getiri = ay sonu kasa / ay başı kasa − 1.`);
  L.push(`Her kural ${SEEDS} farklı rastgele sinyal sırasıyla denendi; değerler ortanca, "kötü %10" = en kötü sıraların %10'u. Pozisyon teminatı kasa/K (izole); kaldıraç en fazla ${LCAP}x; ters hareket teminatın %90'ına ulaşırsa likidasyon.`, '');
  const results = [];
  (variants || []).forEach((vname, vi) => {
    const idx = []; for (let i = 0; i < N; i++) if (A.v[i] === vi && A.vol[i] >= VOLMIN && A.age[i] >= AGEMIN) idx.push(i);
    // ATR% giriş zaman dilimine ait; günlük oynaklığa çevir (karekök kuralı): 15m x√96, 1h x√24, 4h x√6, günlük x1
    { const m = /^(\d+)(m|h|d)\b/.exec(vname), mins = m ? +m[1] * (m[2] === 'm' ? 1 : m[2] === 'h' ? 60 : 1440) : 1440; DAYF = Math.sqrt(1440 / mins); }
    if (!idx.length) return;
    let s = 0, w = 0; for (const i of idx) { s += A.ret[i]; if (A.ret[i] > 0) w++; }
    const longN = idx.filter(i => A.side[i] === 1).length;
    L.push(`${vname}`);
    L.push(`  sinyal başı (kaldıraç 1): ${idx.length} işlem (${longN} long), ortalama %${(s / idx.length * 100).toFixed(3)}, kazanan %${(w / idx.length * 100).toFixed(1)}`);
    const per = RULES.map(() => []);
    for (let sd = 1; sd <= SEEDS; sd++) {
      const R = mul(sd * 7919 + vi), key = new Float64Array(idx.length); for (let j = 0; j < idx.length; j++) key[j] = R();
      const ordJ = Array.from(idx.keys()).sort((a, b) => A.et[idx[a]] - A.et[idx[b]] || key[a] - key[b]), ord = ordJ.map(j => idx[j]);
      RULES.forEach((Ru, ri) => per[ri].push(run(ord, Ru)));
    }
    RULES.forEach((Ru, ri) => {
      const rs = per[ri], g = f => rs.map(f), lo = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length * 0.1)];
      const o = { ag: med(g(r => r.a.geo)), ag10: lo(g(r => r.a.geo)), add: med(g(r => r.a.dd)), am: med(g(r => r.a.mult)), aw: med(g(r => r.a.worst)), bg: med(g(r => r.b.geo)), bg10: lo(g(r => r.b.geo)), bdd: med(g(r => r.b.dd)), bm: med(g(r => r.b.mult)), bw: med(g(r => r.b.worst)), bp: med(g(r => r.b.pos)), bn: rs[0].b.n, liq: med(g(r => r.liq)), tk: med(g(r => r.taken)) };
      results.push({ vi, vname, ri, o });
      L.push(`  ${Ru.id} ${Ru.name}: öğr %${pct(o.ag)}/ay (kötü %10: %${pct(o.ag10)}), düşüş %${pct(o.add)}, kasa x${o.am.toFixed(2)} | doğr %${pct(o.bg)}/ay (kötü %10: %${pct(o.bg10)}), düşüş %${pct(o.bdd)}, kasa x${o.bm.toFixed(2)}, en kötü ay %${pct(o.bw)}, artı ay ${o.bp}/${o.bn} · likidasyon ${o.liq}`);
      csv.push([`"${vname}"`, Ru.id, pct(o.ag), pct(o.ag10), pct(o.add), o.am.toFixed(3), pct(o.aw), pct(o.bg), pct(o.bg10), pct(o.bdd), o.bm.toFixed(3), pct(o.bw), o.bp, o.bn, o.liq, o.tk].join(','));
    });
    L.push('');
  });
  // Coin bazında döküm (ilk varyant, sinyal başı, kaldıraç 1): büyük coinler + en iyi/en kötü 10 (en az 20 işlem)
  if (variants && variants.length) {
    const per = new Map(); for (let i = 0; i < N; i++) { if (A.v[i] !== 0 || A.vol[i] < VOLMIN || A.age[i] < AGEMIN) continue; const c = coins[A.coin[i]]; const o = per.get(c) || { n: 0, s: 0, w: 0, a: 0, as: 0 }; o.n++; o.s += A.ret[i]; if (A.ret[i] > 0) o.w++; if (A.et[i] < cutM) { o.a++; o.as += A.ret[i]; } per.set(c, o); }
    const fmtc = ([c, o]) => `${c} ${o.n} işlem ort %${(o.s / o.n * 100).toFixed(2)} kazanan %${Math.round(o.w / o.n * 100)}`;
    L.push('COİN BAZINDA · ' + variants[0] + ' · sinyal başı, kaldıraç 1, tüm dönem');
    const MAJ = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT', 'LTCUSDT', 'TRXUSDT'];
    L.push('  büyükler: ' + MAJ.filter(c => per.has(c)).map(c => fmtc([c, per.get(c)])).join(' · '));
    const ok = [...per.entries()].filter(([, o]) => o.n >= 20).sort((x, y) => y[1].s / y[1].n - x[1].s / x[1].n);
    L.push(`  en az 20 işlemi olan ${ok.length} coinin ${ok.filter(([, o]) => o.s > 0).length} tanesi artıda.`);
    L.push('  en iyi 10: ' + ok.slice(0, 10).map(fmtc).join(' · '));
    L.push('  en kötü 10: ' + ok.slice(-10).reverse().map(fmtc).join(' · '));
    L.push('');
  }
  // Ön kayıtlı seçim: öğrenmede düşüşü %30'u geçmeyenler içinde aylık getirisi en yüksek varyant+kural
  let pick = null;
  try { const f = path.join(process.cwd(), 'config', cfg.pickFile || 'mm_pick.json'); if (fs.existsSync(f)) pick = JSON.parse(fs.readFileSync(f, 'utf8')).pick; } catch (e) { }
  const cand = results.filter(r => r.o.add <= 0.30).sort((x, y) => y.o.ag - x.o.ag);
  const sel = pick ? results.find(r => r.vname === pick.variant && RULES[r.ri].id === pick.rule) : cand[0];
  L.push('SEÇİM KURALI: öğrenme döneminde en büyük düşüşü %30\'u geçmeyenler içinde aylık getirisi en yüksek varyant + kural' + (pick ? ' (3 yıllık çalışmadan sabitlendi)' : ''));
  if (sel) L.push(`  SEÇİLEN: ${sel.vname} · ${RULES[sel.ri].id} ${RULES[sel.ri].name}\n    öğr %${pct(sel.o.ag)}/ay, düşüş %${pct(sel.o.add)} | doğr %${pct(sel.o.bg)}/ay (kötü %10: %${pct(sel.o.bg10)}), düşüş %${pct(sel.o.bdd)}, kasa x${sel.o.bm.toFixed(2)}, artı ay ${sel.o.bp}/${sel.o.bn}`);
  else L.push('  Koşulu sağlayan yok.');
  L.push(`  Öğrenmede artı olan ${results.filter(r => r.o.ag > 0).length}/${results.length} kombinasyonun ${results.filter(r => r.o.ag > 0 && r.o.bg > 0).length} tanesi doğrulamada da artı.`);
  L.push('', 'ÖĞRENMEYE GÖRE İLK 15 (düşüş sınırı yok):');
  for (const r of results.slice().sort((x, y) => y.o.ag - x.o.ag).slice(0, 15)) L.push(`  ${r.vname} · ${RULES[r.ri].id}: öğr %${pct(r.o.ag)}/ay (düşüş %${pct(r.o.add)}) | doğr %${pct(r.o.bg)}/ay (düşüş %${pct(r.o.bdd)})`);
  if (skipped.length) L.push('', 'Atlanan: ' + skipped.slice(0, 20).join(' | '));
  fs.writeFileSync(path.join(OUT, 'kasa.txt'), L.join('\n'));
  fs.writeFileSync(path.join(OUT, 'kasa.csv'), csv.join('\n'));
  if (sel) fs.writeFileSync(path.join(OUT, 'secilen.json'), JSON.stringify({ variant: sel.vname, rule: RULES[sel.ri].id }, null, 1));
  console.log('kasa raporu yazıldı: ' + N + ' işlem');
}
module.exports.core = core;
module.exports.RULES = RULES;
