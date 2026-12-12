// Tüm parçaları birleştirir ve analiz eder. Kullanım: node lab/analyze.js <work_klasörü> <sonuç_klasörü>
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const LAB = require('../engine.js');

const WORK = process.argv[2] || 'work', RES = process.argv[3] || 'results';
const MIN = 60000, DAY = 86400000;
const REASONS = ['TP', 'Lassron dönüş', 'Lassron nötr', 'Ters sinyal', 'Süre stopu', 'Felaket stopu', 'Açık (dönem sonu)'];
const VARS = LAB.VARIANTS;
const acfg = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'analyze.json'), 'utf8')); } catch (e) { return {}; } })();
const SLOTS = acfg.slots || 3, USD = acfg.usd || 10, LEV = acfg.leverage || 1;

function walk(d, out = []) { if (!fs.existsSync(d)) return out; for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p, out); else out.push(p); } return out; }
const f1 = x => x === Infinity ? '∞' : (isFinite(x) ? x.toFixed(1) : '—');
const f2 = x => x === Infinity ? '∞' : (isFinite(x) ? x.toFixed(2) : '—');
const nf = (x, d) => isFinite(x) ? (+x).toFixed(d) : '';
const iso = ms => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');

fs.mkdirSync(RES, { recursive: true });
const files = walk(WORK);
const planFile = files.find(f => path.basename(f) === 'plan.json');
const plan = planFile ? JSON.parse(fs.readFileSync(planFile, 'utf8')) : null;
const status = { created: new Date().toISOString(), plan: plan ? { start: plan.start && iso(plan.start), end: plan.end && iso(plan.end), syms: plan.syms && plan.syms.length, method: plan.method, archiveOk: plan.archiveOk, shards: plan.shards, log: plan.log, error: plan.error } : 'plan yok', shards: [] };
if (plan && plan.cfg && (plan.cfg.mode === 'ema99' || plan.cfg.mode === 'bbdip' || plan.cfg.mode === 'most' || plan.cfg.mode === 'mmtrades')) { require('./mm_report.js')(files, plan, RES); process.exit(0); }
if (plan && plan.cfg && plan.cfg.mode === 'rev') { require('./rev_report.js')(files, plan, RES); process.exit(0); }
if (plan && plan.cfg && plan.cfg.mode === 'arb') { require('./arb_report.js')(files, plan, RES); process.exit(0); }
if (plan && plan.cfg && plan.cfg.mode === 'scan2' && plan.cfg.mm) { require('./mm_report.js')(files, plan, RES); process.exit(0); }
if (plan && plan.cfg && plan.cfg.mode === 'scan2') { require('./research.js')(files, plan, RES); require('./lev_report.js')(files, plan, RES); process.exit(0); }
if (plan && plan.cfg && plan.cfg.mode === 'scan') { require('./scan_report.js')(files, plan, RES); process.exit(0); }
if (plan && plan.cfg && plan.cfg.mode === 'features') { require('./pack_features.js')(files, plan, RES); process.exit(0); }
if (plan && plan.cfg && (plan.cfg.mode === 'research' || plan.cfg.mode === 'strat')) { require('./research.js')(files, plan, RES); if (plan.cfg.mode === 'strat') require('./strat_report.js')(files, plan, RES); process.exit(0); }
if (!plan || plan.error || !plan.syms) { fs.writeFileSync(path.join(RES, 'durum.json'), JSON.stringify(status, null, 1)); console.log('plan yok/hatalı'); process.exit(0); }

// ---------- parçaları yükle ----------
const G = { coin: [], v: [], side: [], rsn: [], et: [], xt: [], ep: [], xp: [], ret: [], fund: [], mae: [], mfe: [], feat: [] };
const NUMERIC = Object.keys(G);
const coins = [], info = [], skipped = [], feats = []; let featKeys = null;
const parts = [];
for (const jf of files.filter(f => /shard_\d+\.json$/.test(f))) {
  const m = JSON.parse(fs.readFileSync(jf, 'utf8'));
  status.shards.push({ shard: m.shard, coins: m.coins && m.coins.length, skipped: m.skipped && m.skipped.length, trades: m.n, sec: m.sec, mb: m.stats && Math.round(m.stats.bytes / 1048576), err: m.error ? String(m.error).slice(0, 400) : undefined });
  if (m.error) { (m.skipped || []).forEach(s => skipped.push(s)); continue; }
  const bf = jf.replace(/\.json$/, '.bin.gz'); if (!fs.existsSync(bf)) continue;
  const raw = zlib.gunzipSync(fs.readFileSync(bf));
  const col = {}; for (const c of m.meta) { const Tp = globalThis[c.type]; col[c.name] = new Tp(raw.buffer.slice(raw.byteOffset + c.off, raw.byteOffset + c.off + c.len * Tp.BYTES_PER_ELEMENT)); }
  parts.push({ m, col });
}
parts.sort((a, b) => a.m.shard - b.m.shard);
let N = 0; for (const p of parts) N += p.m.n;
const A = { coin: new Uint32Array(N), v: new Uint8Array(N), side: new Int8Array(N), rsn: new Uint8Array(N), et: new Uint32Array(N), xt: new Uint32Array(N), ep: new Float64Array(N), xp: new Float64Array(N), ret: new Float32Array(N), fund: new Float32Array(N), mae: new Float32Array(N), mfe: new Float32Array(N), feat: new Int32Array(N) };
let off = 0, fOff = 0;
for (const { m, col } of parts) {
  const cOff = coins.length; featKeys = m.featKeys;
  m.coins.forEach(s => coins.push(s)); m.info.forEach(x => info.push(x)); m.skipped.forEach(s => skipped.push(s));
  for (const k of NUMERIC) A[k].set(col[k], off);
  for (let i = 0; i < m.n; i++) { A.coin[off + i] += cOff; if (A.feat[off + i] >= 0) A.feat[off + i] += fOff; }
  const nk = featKeys.length, nf_ = col.feats.length / nk;
  for (let j = 0; j < nf_; j++) feats.push(col.feats.subarray(j * nk, j * nk + nk));
  fOff += nf_; off += m.n;
}
const infoBy = Object.fromEntries(info.map(x => [x.sym, x]));
const CUT = Math.round(plan.cut / MIN);
const seg = i => A.et[i] < CUT ? 0 : 1;
const FI = k => featKeys.indexOf(k);
const fv = (i, k) => { const j = A.feat[i]; return j < 0 ? NaN : feats[j][FI(k)]; };
const byVar = VARS.map(() => []);
for (let i = 0; i < N; i++) byVar[A.v[i]].push(i);
const idxOf = id => byVar[VARS.findIndex(V => V.id === id)];

// ---------- istatistik ----------
function acc() { return { n: 0, w: 0, sum: 0, gp: 0, gl: 0, worst: 0, fund: 0, an: 0, asum: 0, bn: 0, bsum: 0, bw: 0, bgp: 0, bgl: 0 }; }
function addA(a, r, sg, f) {
  a.n++; a.sum += r; a.fund += f; if (r > 0) { a.w++; a.gp += r; } else a.gl -= r; if (r < a.worst) a.worst = r;
  if (sg === 0) { a.an++; a.asum += r; } else { a.bn++; a.bsum += r; if (r > 0) { a.bw++; a.bgp += r; } else a.bgl -= r; }
}
function fin(a) { a.win = a.n ? a.w / a.n * 100 : 0; a.avg = a.n ? a.sum / a.n : 0; a.pf = a.gl > 0 ? a.gp / a.gl : (a.gp > 0 ? Infinity : 0); a.bwin = a.bn ? a.bw / a.bn * 100 : 0; a.bpf = a.bgl > 0 ? a.bgp / a.bgl : (a.bgp > 0 ? Infinity : 0); return a; }
function groupI(idx, key, order) {
  const m = new Map();
  for (const i of idx) { const k = key(i); if (k === null || k === undefined) continue; let a = m.get(k); if (!a) { a = acc(); m.set(k, a); } addA(a, A.ret[i] * 100, seg(i), A.fund[i] * 100); }
  const keys = order ? order.filter(k => m.has(k)) : [...m.keys()];
  return keys.map(k => [k, fin(m.get(k))]);
}
const all = idx => (groupI(idx, () => 1)[0] || [0, fin(acc())])[1];
function maxDD(idx, w = 100) {
  const o = Uint32Array.from(idx).sort((a, b) => A.xt[a] - A.xt[b]); let eq = 0, pk = 0, dd = 0;
  for (const i of o) { eq += A.ret[i] * w; if (eq > pk) pk = eq; if (pk - eq > dd) dd = pk - eq; }
  return dd;
}
function bucket(x, edges, labels) { if (!isFinite(x)) return null; for (let i = 0; i < edges.length; i++) if (x <= edges[i]) return labels[i]; return labels[labels.length - 1]; }
const AGE_E = [2, 6, 12, 24, 48, Infinity], AGE_L = ['1-2 mum (≤8 saat)', '3-6 mum (≤1 gün)', '7-12 mum (≤2 gün)', '13-24 mum (≤4 gün)', '25-48 mum (≤8 gün)', '49+ mum'];
const REM_E = [0, 1, 3, 6, 12, Infinity], REM_L = ['Aynı mumda bitti', '1 mum sonra', '2-3 mum sonra', '4-6 mum sonra', '7-12 mum sonra', '13+ mum sonra'];
const monthKey = i => { const d = new Date(A.xt[i] * MIN); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };
const FEATS = [['age', 'Trend yaşı (4s mum)'], ['spread', 'EMA farkı / Lassron eşiği'], ['slope', 'EMA farkının trend yönünde değişimi (ATR)'], ['ema99', 'Fiyatın 4s EMA99 uzaklığı (ATR)'], ['rsi', 'Girişteki RSI'], ['utc', 'UTC gün açılışından değişim %'], ['atr1', '1 dk ATR %'], ['atr4', '4s ATR %'], ['hour', 'Giriş saati (UTC)'], ['btc', 'BTC 4s rejimi işlem yönüne göre'], ['liq', 'Coinin günlük hacmi (USDT)']];
function featKey(idx, key) {
  const val = i => key === 'btc' ? fv(i, 'btc') * A.side[i] : key === 'liq' ? (infoBy[coins[A.coin[i]]] || {}).qvDay : fv(i, key);
  if (key === 'btc') { const L = { '1': 'Aynı yönde', '0': 'Nötr', '-1': 'Ters yönde' }; return [i => { const x = val(i); return isFinite(x) ? L[String(x)] : null; }, ['Aynı yönde', 'Nötr', 'Ters yönde']]; }
  if (key === 'hour') { const lab = h => { const a = Math.floor(h / 4) * 4; return `${String(a).padStart(2, '0')}-${String(a + 3).padStart(2, '0')}`; }; return [i => { const x = val(i); return isFinite(x) ? lab(x) : null; }, ['00-03', '04-07', '08-11', '12-15', '16-19', '20-23']]; }
  const xs = []; for (const i of idx) { const x = val(i); if (isFinite(x)) xs.push(x); }
  if (xs.length < 25) return [() => null, []];
  xs.sort((a, b) => a - b);
  const q = p => xs[Math.min(xs.length - 1, Math.floor(p * xs.length))], e = [q(0.2), q(0.4), q(0.6), q(0.8)];
  const fmt = x => Math.abs(x) >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : Math.abs(e[3] - e[0]) < 10 ? x.toFixed(2) : x.toFixed(0);
  const b = [xs[0], ...e, xs[xs.length - 1]], labels = [0, 1, 2, 3, 4].map(j => `${j + 1}. grup (${fmt(b[j])} … ${fmt(b[j + 1])})`);
  return [i => { const x = val(i); if (!isFinite(x)) return null; for (let j = 0; j < 4; j++) if (x <= e[j]) return labels[j]; return labels[4]; }, labels];
}

// ---------- botun birebir taklidi: aynı anda en fazla SLOTS işlem, işlem başı USD, kaldıraç LEV ----------
function portfolio(idx) {
  const o = Uint32Array.from(idx).sort((a, b) => A.et[a] - A.et[b] || A.coin[a] - A.coin[b]);
  const open = [], taken = [];
  for (const i of o) {
    for (let j = open.length - 1; j >= 0; j--) if (open[j] < A.et[i]) open.splice(j, 1);
    if (open.length < SLOTS) { open.push(A.xt[i]); taken.push(i); }
  }
  // kaldıraçlı likidasyon kontrolü: ters hareket >= 1/kaldıraç (bakım marjı payıyla %90'ı) ise tüm teminat gider
  const liqAt = 0.9 / LEV; let liq = 0;
  const pnl = i => { if (A.mae[i] >= liqAt) { return -USD; } return USD * LEV * A.ret[i]; };
  for (const i of taken) if (A.mae[i] >= liqAt) liq++;
  const s = Uint32Array.from(taken).sort((a, b) => A.xt[a] - A.xt[b]);
  let eq = 0, pk = 0, dd = 0, w = 0, worst = 0, a = 0, b = 0, an = 0, bn = 0; const months = new Map();
  for (const i of s) {
    const p = pnl(i); eq += p; if (eq > pk) pk = eq; if (pk - eq > dd) dd = pk - eq; if (p > 0) w++; if (p < worst) worst = p;
    if (seg(i) === 0) { a += p; an++; } else { b += p; bn++; }
    const mk = monthKey(i), e = months.get(mk) || { n: 0, usd: 0, worst: 0 }; e.n++; e.usd += p; if (p < e.worst) e.worst = p; months.set(mk, e);
  }
  return { n: s.length, signals: idx.length, win: s.length ? w / s.length * 100 : 0, usd: eq, dd, worst, a, b, an, bn, liq, months };
}

// ---------- çıktılar ----------
const lines = [];
const P = s => lines.push(s);
const okCoins = info.length, fundCov = info.filter(x => x.fundN > 0).length, apiCur = info.filter(x => x.fundApi === true).length;
P(`LASSRON v3 · 1 DAKİKALIK · ${okCoins} COIN · ${plan.days} GÜN`);
P(`Dönem: ${iso(plan.start)} → ${iso(plan.end)} UTC · Doğrulama başlangıcı (son üçte bir): ${iso(plan.cut)}`);
P(`Coin listesi: ${plan.method} · İşlenen ${okCoins}, atlanan ${skipped.length}`);
P(`Maliyetler: komisyon giriş %0,05 + çıkış %0,05 (Binance standart taker). Funding: ${fundCov} coinde gerçek funding geçmişi; içinde bulunulan ay için API ${apiCur ? 'kullanıldı' : 'erişilemedi, o günler fundingsiz'}. Dolum: sinyalden sonraki mumun açılışı, ek kayma yok.`);
P(`Bot taklidi: aynı anda en fazla ${SLOTS} işlem, işlem başı ${USD} USD, kaldıraç ${LEV}.`);
const fmtRow = (k, s) => `${k}: n=${s.n} kazanan=${f1(s.win)}% toplam=${f1(s.sum)}% ort=${f2(s.avg)}% en kötü=${f1(s.worst)}% funding=${f1(s.fund)}% | öğr n=${s.an} top=${f1(s.asum)}% | doğr n=${s.bn} top=${f1(s.bsum)}%`;
const section = (title, rows) => { P(''); P(title); for (const [k, s] of rows) P(fmtRow(k, s)); };
const I0 = idxOf('V0');
section('KAPANIŞ ŞEKLİ (V0 · v3 aynen, her sinyal)', groupI(I0, i => REASONS[A.rsn[i]], REASONS));
section('TREND YAŞI (V0)', groupI(I0, i => bucket(fv(i, 'age'), AGE_E, AGE_L), AGE_L));
section('TRENDİN BİTMESİNE KALAN (V0, teşhis — işlem anında bilinemez)', groupI(I0, i => bucket(fv(i, 'remain'), REM_E, REM_L), REM_L));
section('YÖN (V0)', groupI(I0, i => A.side[i] === 1 ? 'Long' : 'Short', ['Long', 'Short']));
section('AYLAR (V0)', groupI(I0, monthKey).sort((x, y) => x[0] < y[0] ? -1 : 1));

P(''); P('DENEMELER — her sinyal alınırsa (işlem başı % toplamı)');
const VS = VARS.map(V => { const idx = idxOf(V.id), s = all(idx); s.dd = maxDD(idx); return { V, idx, s }; });
for (const { V, s } of VS) P(`${V.id} ${V.name}: öğr n=${s.an} top=${f1(s.asum)}% | doğr n=${s.bn} top=${f1(s.bsum)}% kaz=${f1(s.bwin)}% pf=${f2(s.bpf)} | tümü top=${f1(s.sum)}% en kötü=${f1(s.worst)}% funding=${f1(s.fund)}% maks düşüş=${f1(s.dd)}%`);

P(''); P(`BOT TAKLİDİ — ${SLOTS} slot, ${USD} USD, kaldıraç ${LEV} (USD)`);
const PF = VS.map(({ V, idx }) => ({ V, p: portfolio(idx) }));
for (const { V, p } of PF) P(`${V.id} ${V.name}: alınan ${p.n}/${p.signals} sinyal · kazanan ${f1(p.win)}% · toplam ${f2(p.usd)} USD (öğr ${f2(p.a)} / doğr ${f2(p.b)}) · maks düşüş ${f2(p.dd)} USD · en kötü işlem ${f2(p.worst)} USD · likidasyon ${p.liq}`);
const best = PF.filter(x => x.p.bn >= 30).sort((x, y) => y.p.b - x.p.b)[0];
for (const x of [PF[0], best].filter((v, i, a) => v && a.indexOf(v) === i)) {
  P(''); P(`BOT TAKLİDİ AYLIK — ${x.V.id} ${x.V.name}`);
  for (const [k, e] of [...x.p.months.entries()].sort()) P(`${k}: ${e.n} işlem · ${f2(e.usd)} USD · en kötü ${f2(e.worst)} USD`);
}
for (const [k, n] of FEATS) { const [kf, order] = featKey(I0, k); section('ÖLÇÜ (V0): ' + n, groupI(I0, kf, order)); }
P(''); P('EN KÖTÜ 40 İŞLEM (V0)');
for (const i of I0.slice().sort((a, b) => A.ret[a] - A.ret[b]).slice(0, 40)) P(`${coins[A.coin[i]]} ${A.side[i] === 1 ? 'L' : 'S'} giriş ${iso(A.et[i] * MIN)} çıkış ${iso(A.xt[i] * MIN)} ${REASONS[A.rsn[i]]} getiri ${f2(A.ret[i] * 100)}% ters ${f2(A.mae[i] * 100)}% trend yaşı ${fv(i, 'age')} kalan ${fv(i, 'remain')}`);
if (skipped.length) { P(''); P('ATLANAN: ' + skipped.join(' · ')); }
fs.writeFileSync(path.join(RES, 'ozet.txt'), lines.join('\n'));

// CSV'ler
const HH = 'n,toplam_pct,kazanan_pct,en_kotu_pct,funding_pct,ogr_n,ogr_toplam_pct,dogr_n,dogr_toplam_pct';
const row = (a, b, s) => [a, b, s.n, nf(s.sum, 3), nf(s.win, 2), nf(s.worst, 3), nf(s.fund, 3), s.an, nf(s.asum, 3), s.bn, nf(s.bsum, 3)].join(',');
const csv = { denemeler_ozet: ['deneme,ad,' + HH + ',maks_dusus_pct,dogr_kar_faktoru'], denemeler_aylik: ['deneme,ay,' + HH], denemeler_coin: ['deneme,coin,' + HH], denemeler_kapanis: ['deneme,kapanis,' + HH], portfoy_ozet: ['deneme,ad,alinan,sinyal,kazanan_pct,toplam_usd,ogr_usd,dogr_usd,maks_dusus_usd,en_kotu_usd,likidasyon'], portfoy_aylik: ['deneme,ay,islem,usd,en_kotu_usd'] };
for (const { V, idx, s } of VS) {
  csv.denemeler_ozet.push(row(V.id, V.name, s) + ',' + nf(s.dd, 3) + ',' + nf(s.bpf, 3));
  for (const [k, x] of groupI(idx, monthKey).sort((a, b) => a[0] < b[0] ? -1 : 1)) csv.denemeler_aylik.push(row(V.id, k, x));
  for (const [k, x] of groupI(idx, i => A.coin[i])) csv.denemeler_coin.push(row(V.id, coins[k], x));
  for (const [k, x] of groupI(idx, i => REASONS[A.rsn[i]], REASONS)) csv.denemeler_kapanis.push(row(V.id, k, x));
}
for (const { V, p } of PF) {
  csv.portfoy_ozet.push([V.id, V.name, p.n, p.signals, nf(p.win, 2), nf(p.usd, 2), nf(p.a, 2), nf(p.b, 2), nf(p.dd, 2), nf(p.worst, 2), p.liq].join(','));
  for (const [k, e] of [...p.months.entries()].sort()) csv.portfoy_aylik.push([V.id, k, e.n, nf(e.usd, 2), nf(e.worst, 2)].join(','));
}
csv.coinler = ['coin,mum,long_sinyal,short_sinyal,ilk_mum_utc,son_mum_utc,funding_kaydi,gunluk_hacim_usdt,sure_sn', ...info.map(x => [x.sym, x.bars, x.long, x.short, iso(x.from), iso(x.to), x.fundN, Math.round(x.qvDay), x.sec].join(','))];
for (const [k, arr] of Object.entries(csv)) fs.writeFileSync(path.join(RES, k + '.csv'), arr.join('\n'));

// v3 işlem listesi (özelliklerle) — sıkıştırılmış, 40 MB altı parçalar
if (acfg.export_v0 !== false) {
  const H = 'coin,yon,giris_utc,giris_fiyat,cikis_utc,cikis_fiyat,kapanis,getiri_pct,funding_pct,ters_hareket_pct,lehte_hareket_pct,donem,' + featKeys.join(',') + ',gunluk_hacim';
  let out = [H], part = 1, bytes = 0;
  const flush = () => { const gz = zlib.gzipSync(out.join('\n')); fs.writeFileSync(path.join(RES, `v3_islemler_${part}.csv.gz`), gz); part++; out = [H]; bytes = 0; };
  for (const i of I0) {
    const j = A.feat[i];
    const line = [coins[A.coin[i]], A.side[i] === 1 ? 'L' : 'S', iso(A.et[i] * MIN), +A.ep[i].toPrecision(8), iso(A.xt[i] * MIN), +A.xp[i].toPrecision(8), REASONS[A.rsn[i]], nf(A.ret[i] * 100, 3), nf(A.fund[i] * 100, 4), nf(A.mae[i] * 100, 2), nf(A.mfe[i] * 100, 2), seg(i) ? 'B' : 'A',
      ...featKeys.map((k, q) => j < 0 ? '' : nf(feats[j][q], k === 'age' || k === 'remain' || k === 'btc' || k === 'hour' ? 0 : 3)), Math.round((infoBy[coins[A.coin[i]]] || {}).qvDay || 0)].join(',');
    out.push(line); bytes += line.length;
    if (bytes > 160e6) flush();
  }
  flush();
}
// tüm denemelerin sıkıştırılmış ham verisi (yerelde ek analiz için), sığarsa
if (acfg.export_all) {
  const meta = [], bufs = []; let o2 = 0;
  for (const k of NUMERIC) { const arr = A[k]; meta.push({ name: k, type: arr.constructor.name, off: o2, len: arr.length }); const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength); bufs.push(b); o2 += b.length; }
  const fl = Float32Array.from(feats.flatMap(f => Array.from(f))); meta.push({ name: 'feats', type: 'Float32Array', off: o2, len: fl.length }); bufs.push(Buffer.from(fl.buffer)); o2 += fl.byteLength;
  const gz = zlib.gzipSync(Buffer.concat(bufs), { level: 9 });
  if (gz.length < 90e6) { const CH = 45e6; for (let p = 0; p * CH < gz.length; p++) fs.writeFileSync(path.join(RES, `tum_islemler.bin.gz.${p}`), gz.subarray(p * CH, (p + 1) * CH)); fs.writeFileSync(path.join(RES, 'tum_islemler.json'), JSON.stringify({ meta, coins, featKeys, variants: VARS.map(V => V.id), reasons: REASONS, cut: plan.cut, parts: Math.ceil(gz.length / CH) })); }
  else status.exportAll = 'sığmadı: ' + Math.round(gz.length / 1e6) + ' MB';
}
status.trades = N; status.coins = okCoins; status.skipped = skipped.length;
fs.writeFileSync(path.join(RES, 'durum.json'), JSON.stringify(status, null, 1));
console.log(`analiz bitti: ${okCoins} coin, ${N} işlem`);
