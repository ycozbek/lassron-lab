// Teknik gösterge kütüphanesi: TradingView yerleşik göstergelerinin standart tanımlarına göre,
// sıfırdan yazıldı (harici paket yok). Diziler Float64Array; hesaplanamayan değerler NaN.
'use strict';
const NaN_ = NaN;
const F = n => new Float64Array(n).fill(NaN_);

function sma(x, n) { const N = x.length, o = F(N); let s = 0, c = 0; for (let i = 0; i < N; i++) { const v = x[i]; if (v === v) { s += v; c++; } if (i >= n) { const u = x[i - n]; if (u === u) { s -= u; c--; } } if (i >= n - 1 && c === n) o[i] = s / n; } return o; }
function ema(x, n) { const N = x.length, o = F(N), a = 2 / (n + 1); let e = NaN_, s = 0, c = 0; for (let i = 0; i < N; i++) { const v = x[i]; if (!(v === v)) { o[i] = e; continue; } if (!(e === e)) { s += v; c++; if (c === n) { e = s / n; o[i] = e; } continue; } e = a * v + (1 - a) * e; o[i] = e; } return o; }
function rma(x, n) { const N = x.length, o = F(N), a = 1 / n; let e = NaN_, s = 0, c = 0; for (let i = 0; i < N; i++) { const v = x[i]; if (!(v === v)) { o[i] = e; continue; } if (!(e === e)) { s += v; c++; if (c === n) { e = s / n; o[i] = e; } continue; } e = a * v + (1 - a) * e; o[i] = e; } return o; }
function wma(x, n) { const N = x.length, o = F(N), den = n * (n + 1) / 2; for (let i = n - 1; i < N; i++) { let s = 0, ok = true; for (let k = 0; k < n; k++) { const v = x[i - k]; if (!(v === v)) { ok = false; break; } s += v * (n - k); } if (ok) o[i] = s / den; } return o; }
function stdev(x, n) { const N = x.length, o = F(N); let s = 0, s2 = 0; for (let i = 0; i < N; i++) { s += x[i]; s2 += x[i] * x[i]; if (i >= n) { s -= x[i - n]; s2 -= x[i - n] * x[i - n]; } if (i >= n - 1) { const m = s / n; o[i] = Math.sqrt(Math.max(0, s2 / n - m * m)); } } return o; }
function highest(x, n) { const N = x.length, o = F(N), dq = new Int32Array(N); let h = 0, t = 0; for (let i = 0; i < N; i++) { while (t > h && x[dq[t - 1]] <= x[i]) t--; dq[t++] = i; while (dq[h] <= i - n) h++; if (i >= n - 1) o[i] = x[dq[h]]; } return o; }
function lowest(x, n) { const N = x.length, o = F(N), dq = new Int32Array(N); let h = 0, t = 0; for (let i = 0; i < N; i++) { while (t > h && x[dq[t - 1]] >= x[i]) t--; dq[t++] = i; while (dq[h] <= i - n) h++; if (i >= n - 1) o[i] = x[dq[h]]; } return o; }
function shift(x, k) { const N = x.length, o = F(N); for (let i = k; i < N; i++) o[i] = x[i - k]; return o; }
function tr(d) { const N = d.c.length, o = new Float64Array(N); for (let i = 0; i < N; i++) o[i] = i ? Math.max(d.h[i] - d.l[i], Math.abs(d.h[i] - d.c[i - 1]), Math.abs(d.l[i] - d.c[i - 1])) : d.h[i] - d.l[i]; return o; }
const atr = (d, n) => rma(tr(d), n);
function rsi(x, n) { const N = x.length, up = new Float64Array(N), dn = new Float64Array(N); for (let i = 1; i < N; i++) { const ch = x[i] - x[i - 1]; up[i] = ch > 0 ? ch : 0; dn[i] = ch < 0 ? -ch : 0; } up[0] = NaN_; dn[0] = NaN_; const ru = rma(up, n), rd = rma(dn, n), o = F(N); for (let i = 0; i < N; i++) { if (ru[i] === ru[i]) o[i] = rd[i] === 0 ? 100 : ru[i] === 0 ? 0 : 100 - 100 / (1 + ru[i] / rd[i]); } return o; }
function macd(x, f = 12, s = 26, g = 9) { const a = ema(x, f), b = ema(x, s), N = x.length, m = F(N); for (let i = 0; i < N; i++) m[i] = a[i] - b[i]; const sig = ema(m, g), h = F(N); for (let i = 0; i < N; i++) h[i] = m[i] - sig[i]; return { m, sig, h }; }
function stoch(d, n = 14, sk = 3, sd = 3) { const hh = highest(d.h, n), ll = lowest(d.l, n), N = d.c.length, k = F(N); for (let i = 0; i < N; i++) { const r = hh[i] - ll[i]; if (r === r) k[i] = r > 0 ? 100 * (d.c[i] - ll[i]) / r : 50; } const K = sma(k, sk), D = sma(K, sd); return { K, D }; }
function stochRsi(x, nr = 14, ns = 14, sk = 3, sd = 3) { const r = rsi(x, nr), hh = highest(r.map(v => v === v ? v : -Infinity), ns), ll = lowest(r.map(v => v === v ? v : Infinity), ns), N = x.length, k = F(N); for (let i = 0; i < N; i++) { const rg = hh[i] - ll[i]; if (isFinite(rg) && r[i] === r[i]) k[i] = rg > 0 ? 100 * (r[i] - ll[i]) / rg : 50; } const K = sma(k, sk); return { K, D: sma(K, sd) }; }
function cci(d, n = 20) { const N = d.c.length, tp = new Float64Array(N); for (let i = 0; i < N; i++) tp[i] = (d.h[i] + d.l[i] + d.c[i]) / 3; const m = sma(tp, n), o = F(N); for (let i = n - 1; i < N; i++) { let md = 0; for (let k = 0; k < n; k++) md += Math.abs(tp[i - k] - m[i]); md /= n; o[i] = md > 0 ? (tp[i] - m[i]) / (0.015 * md) : 0; } return o; }
function willr(d, n = 14) { const hh = highest(d.h, n), ll = lowest(d.l, n), N = d.c.length, o = F(N); for (let i = 0; i < N; i++) { const r = hh[i] - ll[i]; if (r === r) o[i] = r > 0 ? -100 * (hh[i] - d.c[i]) / r : -50; } return o; }
function mfi(d, n = 14) { const N = d.c.length, o = F(N), tp = new Float64Array(N); for (let i = 0; i < N; i++) tp[i] = (d.h[i] + d.l[i] + d.c[i]) / 3; let p = 0, q = 0; const pos = new Float64Array(N), neg = new Float64Array(N); for (let i = 1; i < N; i++) { const mf = tp[i] * d.v[i]; if (tp[i] > tp[i - 1]) pos[i] = mf; else if (tp[i] < tp[i - 1]) neg[i] = mf; } for (let i = 1; i < N; i++) { p += pos[i]; q += neg[i]; if (i > n) { p -= pos[i - n]; q -= neg[i - n]; } if (i >= n) o[i] = q === 0 ? 100 : 100 - 100 / (1 + p / q); } return o; }
function dmi(d, n = 14) { const N = d.c.length, pdm = new Float64Array(N), mdm = new Float64Array(N); for (let i = 1; i < N; i++) { const up = d.h[i] - d.h[i - 1], dn = d.l[i - 1] - d.l[i]; pdm[i] = up > dn && up > 0 ? up : 0; mdm[i] = dn > up && dn > 0 ? dn : 0; } pdm[0] = NaN_; mdm[0] = NaN_; const t = tr(d); t[0] = NaN_; const rt = rma(t, n), rp = rma(pdm, n), rm = rma(mdm, n), P = F(N), M = F(N), dx = F(N); for (let i = 0; i < N; i++) { if (rt[i] > 0) { P[i] = 100 * rp[i] / rt[i]; M[i] = 100 * rm[i] / rt[i]; const s = P[i] + M[i]; dx[i] = s > 0 ? 100 * Math.abs(P[i] - M[i]) / s : 0; } } return { P, M, adx: rma(dx, n) }; }
function aroon(d, n = 25) { const N = d.c.length, up = F(N), dn = F(N); for (let i = n; i < N; i++) { let hi = -Infinity, hk = 0, lo = Infinity, lk = 0; for (let k = 0; k <= n; k++) { if (d.h[i - k] >= hi) { if (d.h[i - k] > hi) { hi = d.h[i - k]; hk = k; } } if (d.l[i - k] <= lo) { if (d.l[i - k] < lo) { lo = d.l[i - k]; lk = k; } } } up[i] = 100 * (n - hk) / n; dn[i] = 100 * (n - lk) / n; } return { up, dn }; }
function bb(x, n = 20, k = 2) { const m = sma(x, n), s = stdev(x, n), N = x.length, u = F(N), l = F(N); for (let i = 0; i < N; i++) { u[i] = m[i] + k * s[i]; l[i] = m[i] - k * s[i]; } return { m, u, l }; }
function kc(d, n = 20, k = 2, an = 10) { const m = ema(d.c, n), a = atr(d, an), N = d.c.length, u = F(N), l = F(N); for (let i = 0; i < N; i++) { u[i] = m[i] + k * a[i]; l[i] = m[i] - k * a[i]; } return { m, u, l }; }
function supertrend(d, factor = 3, n = 10) { // TradingView ta.supertrend: yön -1 = yükseliş, +1 = düşüş
  const N = d.c.length, a = atr(d, n), st = F(N), dir = new Int8Array(N); let up = NaN_, lo = NaN_, prevSt = NaN_;
  for (let i = 0; i < N; i++) {
    const hl2 = (d.h[i] + d.l[i]) / 2; let u = hl2 + factor * a[i], l = hl2 - factor * a[i];
    if (!(a[i] === a[i])) { dir[i] = 1; continue; }
    const pc = i ? d.c[i - 1] : d.c[i];
    l = (lo === lo && !(l > lo || pc < lo)) ? lo : l;
    u = (up === up && !(u < up || pc > up)) ? up : u;
    let dr;
    if (!(prevSt === prevSt)) dr = 1;
    else if (prevSt === up) dr = d.c[i] > u ? -1 : 1;
    else dr = d.c[i] < l ? 1 : -1;
    const s = dr === -1 ? l : u; st[i] = s; dir[i] = dr; prevSt = s; up = u; lo = l;
  }
  return { st, dir };
}
function psar(d, start = 0.02, inc = 0.02, max = 0.2) { // Wilder parabolik SAR; trend +1 yükseliş, -1 düşüş
  const N = d.c.length, sar = F(N), trd = new Int8Array(N); if (N < 2) return { sar, trd };
  let up = d.c[1] >= d.c[0], af = start, ep = up ? d.h[1] : d.l[1], s = up ? d.l[0] : d.h[0];
  for (let i = 1; i < N; i++) {
    s = s + af * (ep - s);
    if (up) { s = Math.min(s, d.l[i - 1], i > 1 ? d.l[i - 2] : d.l[i - 1]); if (d.l[i] < s) { up = false; s = ep; ep = d.l[i]; af = start; } else if (d.h[i] > ep) { ep = d.h[i]; af = Math.min(max, af + inc); } }
    else { s = Math.max(s, d.h[i - 1], i > 1 ? d.h[i - 2] : d.h[i - 1]); if (d.h[i] > s) { up = true; s = ep; ep = d.h[i]; af = start; } else if (d.l[i] < ep) { ep = d.l[i]; af = Math.min(max, af + inc); } }
    sar[i] = s; trd[i] = up ? 1 : -1;
  }
  return { sar, trd };
}
function ichimoku(d, t = 9, k = 26, s = 52) { const mid = n => { const hh = highest(d.h, n), ll = lowest(d.l, n), o = F(d.c.length); for (let i = 0; i < o.length; i++) o[i] = (hh[i] + ll[i]) / 2; return o; }; const tk = mid(t), kj = mid(k), sb = mid(s), N = d.c.length, sa = F(N); for (let i = 0; i < N; i++) sa[i] = (tk[i] + kj[i]) / 2; return { tk, kj, cloudA: shift(sa, k - 1), cloudB: shift(sb, k - 1) }; }
function hma(x, n) { const h = wma(x, Math.floor(n / 2)), f = wma(x, n), N = x.length, r = F(N); for (let i = 0; i < N; i++) r[i] = 2 * h[i] - f[i]; return wma(r, Math.round(Math.sqrt(n))); }
function trix(x, n = 15) { const lx = x.map(Math.log), e = ema(ema(ema(lx, n), n), n), N = x.length, o = F(N); for (let i = 1; i < N; i++) o[i] = 10000 * (e[i] - e[i - 1]); return o; }
function roc(x, n) { const N = x.length, o = F(N); for (let i = n; i < N; i++) o[i] = 100 * (x[i] - x[i - n]) / x[i - n]; return o; }
function vortex(d, n = 14) { const N = d.c.length, vp = new Float64Array(N), vm = new Float64Array(N), t = tr(d); for (let i = 1; i < N; i++) { vp[i] = Math.abs(d.h[i] - d.l[i - 1]); vm[i] = Math.abs(d.l[i] - d.h[i - 1]); } const P = F(N), M = F(N); let a = 0, b = 0, c = 0; for (let i = 1; i < N; i++) { a += vp[i]; b += vm[i]; c += t[i]; if (i > n) { a -= vp[i - n]; b -= vm[i - n]; c -= t[i - n]; } if (i >= n && c > 0) { P[i] = a / c; M[i] = b / c; } } return { P, M }; }
function kama(x, n = 10, fast = 2, slow = 30) { const N = x.length, o = F(N), fs = 2 / (fast + 1), ss = 2 / (slow + 1); let k = NaN_; for (let i = n; i < N; i++) { const ch = Math.abs(x[i] - x[i - n]); let vol = 0; for (let j = i - n + 1; j <= i; j++) vol += Math.abs(x[j] - x[j - 1]); const er = vol > 0 ? ch / vol : 0, sc = Math.pow(er * (fs - ss) + ss, 2); k = k === k ? k + sc * (x[i] - k) : x[i]; o[i] = k; } return o; }
function chop(d, n = 14) { const t = tr(d), hh = highest(d.h, n), ll = lowest(d.l, n), N = d.c.length, o = F(N); let s = 0; for (let i = 0; i < N; i++) { s += t[i]; if (i >= n) s -= t[i - n]; const r = hh[i] - ll[i]; if (i >= n - 1 && r > 0) o[i] = 100 * Math.log10(s / r) / Math.log10(n); } return o; }
function heikin(d) { const N = d.c.length, c = new Float64Array(N), o = new Float64Array(N); for (let i = 0; i < N; i++) { c[i] = (d.o[i] + d.h[i] + d.l[i] + d.c[i]) / 4; o[i] = i ? (o[i - 1] + c[i - 1]) / 2 : (d.o[i] + d.c[i]) / 2; } return { o, c }; }
function linregMom(d, n = 20) { // Squeeze Momentum benzeri: fiyatın (en yüksek+en düşük ortalaması ile SMA ortalamasına) farkının doğrusal regresyon değeri
  const hh = highest(d.h, n), ll = lowest(d.l, n), m = sma(d.c, n), N = d.c.length, x = F(N), o = F(N);
  for (let i = 0; i < N; i++) x[i] = d.c[i] - ((hh[i] + ll[i]) / 2 + m[i]) / 2;
  const sx = n * (n - 1) / 2, sxx = (n - 1) * n * (2 * n - 1) / 6;
  for (let i = n - 1; i < N; i++) { let sy = 0, sxy = 0, ok = true; for (let k = 0; k < n; k++) { const v = x[i - n + 1 + k]; if (!(v === v)) { ok = false; break; } sy += v; sxy += k * v; } if (!ok) continue; const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), a = (sy - b * sx) / n; o[i] = a + b * (n - 1); }
  return o;
}

module.exports = { sma, ema, rma, wma, stdev, highest, lowest, shift, tr, atr, rsi, macd, stoch, stochRsi, cci, willr, mfi, dmi, aroon, bb, kc, supertrend, psar, ichimoku, hma, trix, roc, vortex, kama, chop, heikin, linregMom };
