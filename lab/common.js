// Ortak yardımcılar: Binance veri arşivinden indirme, zip açma, mum ayrıştırma.
// Yalnızca Node.js'in kendi modülleri kullanılır (harici paket yok).
'use strict';
const zlib = require('zlib');

const ARCH = process.env.ARCH_BASE || 'https://data.binance.vision';
const API = process.env.API_BASE || 'https://fapi.binance.com';
const MIN = 60000, DAY = 86400000, H4 = 4 * 3600000;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const stats = { files: 0, bytes: 0, miss: 0, err: 0 };

// İndir: 200 -> Buffer, 404/403 -> null (dosya yok), diğer hatalarda tekrar dener.
async function get(url, tries = 5) {
  for (let a = 0; a < tries; a++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (res.status === 404 || res.status === 403) { stats.miss++; return null; }
      if (res.ok) { const b = Buffer.from(await res.arrayBuffer()); stats.files++; stats.bytes += b.length; return b; }
    } catch (e) { /* ağ hatası: tekrar dene */ }
    await sleep(1000 * (a + 1) * (a + 1));
  }
  stats.err++;
  throw new Error('indirilemedi: ' + url);
}

// Zip içindeki ilk dosyayı çıkar (merkez dizinden okur; veri tanımlayıcılı zip'lerde de çalışır).
function unzipFirst(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('zip okunamadı');
  const cd = buf.readUInt32LE(e + 16);
  if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error('zip okunamadı');
  const method = buf.readUInt16LE(cd + 10), csize = buf.readUInt32LE(cd + 20), lho = buf.readUInt32LE(cd + 42);
  const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
  const comp = buf.subarray(start, start + csize);
  return method === 0 ? comp : zlib.inflateRawSync(comp);
}

// Büyüyebilen mum dizisi
const COLS = ['t', 'o', 'h', 'l', 'c', 'v', 'q', 'cnt', 'tb'];
function builder(cap) { cap = Math.max(16, cap | 0); const b = { n: 0, cap }; for (const k of COLS) b[k] = new Float64Array(cap); return b; }
function grow(b, need) { let c = b.cap; while (c < need) c *= 2; if (c === b.cap) return; for (const k of COLS) { const a = new Float64Array(c); a.set(b[k].subarray(0, b.n)); b[k] = a; } b.cap = c; }
function push(b, t, o, h, l, c, v, q, n, tb) { if (b.n >= b.cap) grow(b, b.n + 1); const i = b.n++; b.t[i] = t; b.o[i] = o; b.h[i] = h; b.l[i] = l; b.c[i] = c; b.v[i] = v; b.q[i] = q || 0; b.cnt[i] = n || 0; b.tb[i] = tb || 0; }
function done(b) { const o = {}; for (const k of COLS) o[k] = b[k].subarray(0, b.n); return o; }

// Arşiv CSV'sini ekle: [from, to) aralığındaki kapanmış mumlar, artan zaman sırasıyla.
function addCsv(b, csvBuf, from, to, barMs) {
  const txt = csvBuf.toString('latin1'); const L = txt.length; let pos = 0;
  while (pos < L) {
    let e = txt.indexOf('\n', pos); if (e < 0) e = L;
    const c0 = txt.charCodeAt(pos);
    if (c0 >= 48 && c0 <= 57) {
      const f = txt.slice(pos, e).split(',', 10);
      let t = +f[0]; if (t > 1e14) t = Math.floor(t / 1000);
      if (t >= from && t + barMs <= to && (!b.n || t > b.t[b.n - 1])) push(b, t, +f[1], +f[2], +f[3], +f[4], +f[5], +f[7], +f[8], +f[9]);
    }
    pos = e + 1;
  }
}
function monthsBetween(from, to) { // from'u içeren aydan to'dan önceki son aya kadar
  const out = []; const d = new Date(from); let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  for (;;) { const s = Date.UTC(y, m - 1, 1); if (s >= to) break; out.push({ y, m, s, e: Date.UTC(y, m, 1) }); if (++m > 12) { m = 1; y++; } }
  return out;
}
const ym = mm => `${mm.y}-${String(mm.m).padStart(2, '0')}`;
const ymd = t => new Date(t).toISOString().slice(0, 10);
async function pool(items, k, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(k, items.length) }, async () => { while (i < items.length) { const j = i++; out[j] = await fn(items[j], j); } }));
  return out;
}

// Bir coinin [from, to) aralığındaki mumları: tam aylar aylık zip'ten, yarım ay ve eksik aylar günlük zip'ten.
async function klines(sym, interval, from, to, conc = 6, market = 'futures/um') { // market: 'futures/um' ya da 'spot'
  const barMs = (() => { const m = /^(\d+)([mhd])$/.exec(interval); return m ? +m[1] * { m: MIN, h: 3600000, d: DAY }[m[2]] : H4; })();
  const cur = Date.UTC(new Date(to).getUTCFullYear(), new Date(to).getUTCMonth(), 1);
  const jobs = [];
  for (const mm of monthsBetween(from, to)) {
    if (mm.e <= cur) jobs.push({ kind: 'm', mm });
    else for (let d = Math.max(mm.s, Math.floor(from / DAY) * DAY); d < Math.min(mm.e, to); d += DAY) jobs.push({ kind: 'd', d });
  }
  const res = await pool(jobs, conc, async j => {
    if (j.kind === 'm') {
      const z = await get(`${ARCH}/data/${market}/monthly/klines/${sym}/${interval}/${sym}-${interval}-${ym(j.mm)}.zip`);
      if (z) return [unzipFirst(z)];
      // aylık dosya yoksa (yeni listelenmiş ya da henüz yayınlanmamış) günlüklere bak
      const days = []; for (let d = j.mm.s; d < j.mm.e; d += DAY) if (d + DAY > from && d < to) days.push(d);
      const dz = await pool(days, 4, d => get(`${ARCH}/data/${market}/daily/klines/${sym}/${interval}/${sym}-${interval}-${ymd(d)}.zip`));
      return dz.filter(Boolean).map(unzipFirst);
    }
    const z = await get(`${ARCH}/data/${market}/daily/klines/${sym}/${interval}/${sym}-${interval}-${ymd(j.d)}.zip`);
    return z ? [unzipFirst(z)] : [];
  });
  const b = builder(Math.ceil((to - from) / barMs) + 16);
  for (const parts of res) for (const p of parts) addCsv(b, p, from, to, barMs);
  return done(b);
}

// Funding geçmişi: aylık arşiv; içinde bulunulan ay için API denenir (erişilemezse o günler fundingsiz kalır).
async function funding(sym, from, to) {
  const F = { t: [], r: [], apiOk: null };
  const cur = Date.UTC(new Date(to).getUTCFullYear(), new Date(to).getUTCMonth(), 1);
  const months = monthsBetween(from, to).filter(mm => mm.e <= cur);
  const res = await pool(months, 4, mm => get(`${ARCH}/data/futures/um/monthly/fundingRate/${sym}/${sym}-fundingRate-${ym(mm)}.zip`));
  for (const z of res) {
    if (!z) continue;
    const txt = unzipFirst(z).toString('latin1');
    for (const line of txt.split('\n')) {
      const c0 = line.charCodeAt(0); if (!(c0 >= 48 && c0 <= 57)) continue;
      const f = line.split(','); const t = +f[0], r = +f[f.length - 1];
      if (isFinite(t) && isFinite(r) && t >= from && t < to) { F.t.push(t); F.r.push(r); }
    }
  }
  // içinde bulunulan ay
  let s = Math.max(cur, from);
  if (s < to) {
    try {
      for (let g = 0; g < 10 && s < to; g++) {
        const res2 = await fetch(`${API}/fapi/v1/fundingRate?symbol=${sym}&startTime=${s}&endTime=${to - 1}&limit=1000`, { signal: AbortSignal.timeout(30000) });
        if (!res2.ok) { F.apiOk = false; break; }
        const arr = await res2.json(); F.apiOk = true;
        for (const x of arr) { F.t.push(+x.fundingTime); F.r.push(+x.fundingRate); }
        if (arr.length < 1000) break; s = +arr[arr.length - 1].fundingTime + 1;
      }
    } catch (e) { F.apiOk = false; }
  }
  const idx = F.t.map((_, i) => i).sort((a, b) => F.t[a] - F.t[b]);
  return { t: idx.map(i => F.t[i]), r: idx.map(i => F.r[i]), apiOk: F.apiOk };
}

module.exports = { ARCH, API, MIN, DAY, H4, sleep, stats, get, unzipFirst, klines, funding, pool, monthsBetween, ymd };
