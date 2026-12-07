/* =============================================================================
   Lassron v3 test motoru — sıfırdan yazıldı (üçüncü taraf koddan kopya yok).
   Göstergeler TradingView Pine tanımlarına göre (na = NaN) hesaplanır.
   Uyumsuzluk tespiti: kendi uygulamam (pivot dip/tepe + gösterge ters yönde +
   aradaki mumların iki uç noktayı birleştiren doğruyu kesmemesi).
   ============================================================================= */
var LAB = (function () {
  'use strict';
  var NaN_ = NaN;

  // ---------- temel seri fonksiyonları ----------
  function arr(n) { var a = new Float64Array(n); a.fill(NaN_); return a; }

  function sma(src, n) {
    var N = src.length, out = arr(N), sum = 0, bad = 0;
    for (var i = 0; i < N; i++) {
      var v = src[i];
      if (v !== v) bad++; else sum += v;
      if (i >= n) { var o = src[i - n]; if (o !== o) bad--; else sum -= o; }
      if (i >= n - 1 && bad === 0) out[i] = sum / n;
    }
    return out;
  }
  function sumN(src, n) {
    var s = sma(src, n), out = arr(src.length);
    for (var i = 0; i < src.length; i++) out[i] = s[i] * n;
    return out;
  }
  // Pine ta.ema / ta.rma: ilk değer SMA ile tohumlanır, sonra özyinelemeli
  function smooth(src, n, alpha) {
    var N = src.length, out = arr(N), s = sma(src, n), prev = NaN_;
    for (var i = 0; i < N; i++) {
      var v = src[i];
      if (prev !== prev) { prev = s[i]; out[i] = prev; }
      else if (v !== v) { prev = NaN_; out[i] = NaN_; }
      else { prev = alpha * v + (1 - alpha) * prev; out[i] = prev; }
    }
    return out;
  }
  function ema(src, n) { return smooth(src, n, 2 / (n + 1)); }
  function rma(src, n) { return smooth(src, n, 1 / n); }

  function trueRange(h, l, c) {
    var N = c.length, out = arr(N);
    for (var i = 0; i < N; i++) {
      if (i === 0) out[i] = h[i] - l[i];
      else out[i] = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    }
    return out;
  }
  function atr(h, l, c, n) { return rma(trueRange(h, l, c), n); }

  function rsi(src, n) {
    var N = src.length, u = arr(N), d = arr(N), out = arr(N);
    for (var i = 1; i < N; i++) { u[i] = Math.max(src[i] - src[i - 1], 0); d[i] = Math.max(src[i - 1] - src[i], 0); }
    var ru = rma(u, n), rd = rma(d, n);
    for (var j = 0; j < N; j++) {
      if (ru[j] !== ru[j] || rd[j] !== rd[j]) continue;
      out[j] = rd[j] === 0 ? 100 : (ru[j] === 0 ? 0 : 100 - 100 / (1 + ru[j] / rd[j]));
    }
    return out;
  }
  function highest(src, n) {
    var N = src.length, out = arr(N);
    for (var i = n - 1; i < N; i++) { var m = -Infinity; for (var k = i - n + 1; k <= i; k++) if (src[k] > m) m = src[k]; out[i] = m; }
    return out;
  }
  function lowest(src, n) {
    var N = src.length, out = arr(N);
    for (var i = n - 1; i < N; i++) { var m = Infinity; for (var k = i - n + 1; k <= i; k++) if (src[k] < m) m = src[k]; out[i] = m; }
    return out;
  }
  function meanDev(src, n, mean) {
    var N = src.length, out = arr(N);
    for (var i = n - 1; i < N; i++) {
      if (mean[i] !== mean[i]) continue;
      var s = 0; for (var k = i - n + 1; k <= i; k++) s += Math.abs(src[k] - mean[i]);
      out[i] = s / n;
    }
    return out;
  }

  // ---------- uyumsuzlukta kullanılan 10 gösterge ----------
  function divIndicators(o, h, l, c, v) {
    var N = c.length, i;
    var e12 = ema(c, 12), e26 = ema(c, 26), macd = arr(N);
    for (i = 0; i < N; i++) macd[i] = e12[i] - e26[i];
    var sig = ema(macd, 9), hist = arr(N);
    for (i = 0; i < N; i++) hist[i] = macd[i] - sig[i];
    var r = rsi(c, 14);
    var ll = lowest(l, 14), hh = highest(h, 14), st = arr(N);
    for (i = 0; i < N; i++) { var den = hh[i] - ll[i]; st[i] = den > 0 ? 100 * (c[i] - ll[i]) / den : NaN_; }
    var stoch = sma(st, 3);
    var m10 = sma(c, 10), dv = meanDev(c, 10, m10), cci = arr(N);
    for (i = 0; i < N; i++) cci[i] = dv[i] > 0 ? (c[i] - m10[i]) / (0.015 * dv[i]) : NaN_;
    var mom = arr(N);
    for (i = 10; i < N; i++) mom[i] = c[i] - c[i - 10];
    var obv = arr(N), acc = 0;
    for (i = 0; i < N; i++) { if (i > 0) acc += (c[i] > c[i - 1] ? 1 : c[i] < c[i - 1] ? -1 : 0) * v[i]; obv[i] = acc; }
    var cv = arr(N);
    for (i = 0; i < N; i++) cv[i] = c[i] * v[i];
    var s12cv = sma(cv, 12), s12v = sma(v, 12), s26cv = sma(cv, 26), s26v = sma(v, 26), vw = arr(N);
    for (i = 0; i < N; i++) vw[i] = (s12v[i] > 0 && s26v[i] > 0) ? s12cv[i] / s12v[i] - s26cv[i] / s26v[i] : NaN_;
    var mfv = arr(N);
    for (i = 0; i < N; i++) { var rg = h[i] - l[i]; mfv[i] = rg > 0 ? ((c[i] - l[i]) - (h[i] - c[i])) / rg * v[i] : NaN_; }
    var smf = sma(mfv, 21), sv21 = sma(v, 21), cmf = arr(N);
    for (i = 0; i < N; i++) cmf[i] = sv21[i] > 0 ? smf[i] / sv21[i] : NaN_;
    var up = arr(N), dn = arr(N);
    for (i = 0; i < N; i++) {
      var ch = i > 0 ? c[i] - c[i - 1] : NaN_;
      up[i] = v[i] * (ch <= 0 ? 0 : c[i]);
      dn[i] = v[i] * (ch >= 0 ? 0 : c[i]);
    }
    var su = sumN(up, 14), sd = sumN(dn, 14), mfi = arr(N);
    for (i = 0; i < N; i++) mfi[i] = sd[i] > 0 ? 100 - 100 / (1 + su[i] / sd[i]) : NaN_;
    return { rsi: r, list: [macd, hist, r, stoch, cci, mom, obv, vw, cmf, mfi] };
  }

  // ---------- pivotlar (kapanış üzerinden) ----------
  // Bir pivot, sağındaki 'p' mum kapandığında (i anında) teyit edilir; merkez i-p'dir.
  function pivots(c, p, wantHigh) {
    var N = c.length, flag = new Uint8Array(N);
    for (var i = 2 * p; i < N; i++) {
      var m = i - p, x = c[m], ok = true;
      for (var k = 1; k <= p && ok; k++) {
        var L = c[m - k], R = c[m + k];
        if (wantHigh) { if (!(x >= L) || !(x > R)) ok = false; }
        else { if (!(x <= L) || !(x < R)) ok = false; }
      }
      if (ok) flag[i] = 1;
    }
    return flag;
  }

  // ---------- uyumsuzluk sayısı (her mum için, mum kapanışında) ----------
  // Boğa (pozitif) normal uyumsuzluk: fiyat önceki pivot dipten DAHA DÜŞÜK kapanıyor,
  // gösterge o dipteki değerinden DAHA YÜKSEK; iki uç arasındaki mumlarda hem fiyat
  // hem gösterge uç noktaları birleştiren doğrunun altına inmiyor. Ayı tam tersi.
  function divergenceCounts(c, inds, cfg) {
    var p = cfg.pivot, maxPiv = cfg.maxPivots, maxBars = cfg.maxBars, minLen = 5;
    var N = c.length, pl = pivots(c, p, false), ph = pivots(c, p, true);
    var bull = new Uint8Array(N), bear = new Uint8Array(N), total = new Uint8Array(N);
    var lowsAt = [], highsAt = [];   // en yeni başta: teyit edildiği mum indeksi
    function chordClear(src, i, j, above) {
      // i: güncel mum, j: pivot mumu (j < i). Aradaki her k için src ve c doğrunun doğru tarafında mı?
      var span = i - j, s1 = (src[i] - src[j]) / span, s2 = (c[i] - c[j]) / span;
      for (var k = j + 1; k < i; k++) {
        var lineS = src[j] + s1 * (k - j), lineC = c[j] + s2 * (k - j);
        if (above) { if (src[k] < lineS || c[k] < lineC) return false; }
        else { if (src[k] > lineS || c[k] > lineC) return false; }
      }
      return true;
    }
    for (var i = 0; i < N; i++) {
      if (pl[i]) { lowsAt.unshift(i); if (lowsAt.length > 20) lowsAt.pop(); }
      if (ph[i]) { highsAt.unshift(i); if (highsAt.length > 20) highsAt.pop(); }
      var nb = 0, ns = 0;
      for (var t = 0; t < inds.length; t++) {
        var src = inds[t], cur = src[i];
        if (cur !== cur) continue;
        // boğa
        for (var a = 0; a < Math.min(maxPiv, lowsAt.length); a++) {
          var j = lowsAt[a] - p, len = i - j;
          if (len > maxBars) break;
          if (len <= minLen) continue;
          var sj = src[j];
          if (sj !== sj) continue;
          if (cur > sj && c[i] < c[j] && chordClear(src, i, j, true)) { nb++; break; }
        }
        // ayı
        for (var b = 0; b < Math.min(maxPiv, highsAt.length); b++) {
          var j2 = highsAt[b] - p, len2 = i - j2;
          if (len2 > maxBars) break;
          if (len2 <= minLen) continue;
          var sj2 = src[j2];
          if (sj2 !== sj2) continue;
          if (cur < sj2 && c[i] > c[j2] && chordClear(src, i, j2, false)) { ns++; break; }
        }
      }
      var tot = nb + ns;
      total[i] = tot;
      if (tot >= cfg.minCount) { if (nb > 0) bull[i] = 1; if (ns > 0) bear[i] = 1; }
    }
    return { bull: bull, bear: bear, total: total };
  }

  // ---------- 4 saatlik Lassron + EMA99 (kapanmış mum) ----------
  function htfModel(k4, cfg) {
    var c = k4.c, N = c.length, i;
    var ef = ema(c, cfg.fast), es = ema(c, cfg.slow), at = atr(k4.h, k4.l, c, cfg.atrLen), et = ema(c, cfg.trendLen);
    var diff = arr(N), mar = arr(N), reg = new Int8Array(N), ageBull = new Int32Array(N), ageBear = new Int32Array(N);
    for (i = 0; i < N; i++) {
      diff[i] = ef[i] - es[i]; mar[i] = cfg.mult * at[i];
      reg[i] = diff[i] > mar[i] ? 1 : diff[i] < -mar[i] ? -1 : 0;
      ageBull[i] = reg[i] === 1 ? (i > 0 && reg[i - 1] === 1 ? ageBull[i - 1] + 1 : 1) : 0;
      ageBear[i] = reg[i] === -1 ? (i > 0 && reg[i - 1] === -1 ? ageBear[i - 1] + 1 : 1) : 0;
    }
    // tanı amaçlı: bu rejim kaç mum daha sürdü (GELECEK bilgisi, işlem kararında kullanılmaz)
    var remain = new Int32Array(N);
    for (i = N - 1; i >= 0; i--) remain[i] = (i < N - 1 && reg[i + 1] === reg[i] && reg[i] !== 0) ? remain[i + 1] + 1 : 0;
    return { t: k4.t, c: c, diff: diff, mar: mar, reg: reg, ema99: et, atr: at, ageBull: ageBull, ageBear: ageBear, remain: remain };
  }
  // 1 dk mumun açılış zamanı için KAPANMIŞ son 4H mumunun indeksi
  function htfIndexer(t4, barMs) {
    var H4 = barMs || 4 * 3600000, n = t4.length, ptr = 0;
    return function (t1) {
      while (ptr + 1 < n && t4[ptr + 1] <= t1) ptr++;
      // ptr: t1'i içeren (veya t1'den önceki son) 4H mum; kapanmış olan ptr-1
      if (t4[ptr] > t1) return -1;
      var k = (t1 < t4[ptr] + H4) ? ptr - 1 : ptr;
      return k;
    };
  }

  // ---------- simülasyon ----------
  var FEE = 0.0005;
  function simulate(d, pre, V, segCut) {
    var N = d.c.length, trades = [], pos = 0, ep = 0, et = 0, tp = 0, sl = NaN_, eIdx = -1, entryFeat = null;
    var pend = 0, pendTP = 0, pendSL = NaN_, pendFeat = null, pendClose = false, mae = 0, mfe = 0;
    var tpM = V.tpMult || 1, beF = V.be || 0, beSet = false, dist = 0, pendDist = 0, use1h = V.exitTf === '1h' && pre.reg1h;
    function close(i, px, reason) {
      var ret = pos === 1 ? (px - ep) / ep : (ep - px) / ep;
      trades.push({ v: V.id, side: pos === 1 ? 'L' : 'S', et: et, ep: ep, xt: d.t[i], xp: px, reason: reason,
        ret: ret - 2 * FEE, mae: mae, mfe: mfe, mins: Math.round((d.t[i] - et) / 60000), seg: et < segCut ? 'A' : 'B', f: entryFeat });
      pos = 0; sl = NaN_;
    }
    for (var i = 0; i < N; i++) {
      var O = d.o[i], H = d.h[i], L = d.l[i], C = d.c[i];
      // 1) bekleyen piyasa emirleri açılışta
      if (pendClose && pos !== 0) { close(i, O, pendClose); }
      pendClose = false;
      if (pend !== 0) {
        if (pos !== 0 && pos !== pend) close(i, O, 'Ters sinyal');
        if (pos === 0) { pos = pend; ep = O; et = d.t[i]; tp = pendTP; sl = pendSL; eIdx = i; entryFeat = pendFeat; mae = 0; mfe = 0; beSet = false; dist = pendDist; }
        pend = 0;
      }
      // 2) mum içi çıkışlar (TP limit, stop)
      if (pos !== 0) {
        var hiFirst = Math.abs(H - O) < Math.abs(L - O);
        var tpHit = pos === 1 ? H >= tp : L <= tp, slHit = sl === sl && (pos === 1 ? L <= sl : H >= sl);
        var fav = pos === 1 ? (H - ep) / ep : (ep - L) / ep, adv = pos === 1 ? (ep - L) / ep : (H - ep) / ep;
        if (fav > mfe) mfe = fav; if (adv > mae) mae = adv;
        if (tpHit || slHit) {
          var tpFirst;
          if (tpHit && slHit) tpFirst = pos === 1 ? hiFirst : !hiFirst; else tpFirst = tpHit;
          if (tpFirst) close(i, pos === 1 ? (O >= tp ? O : tp) : (O <= tp ? O : tp), 'TP');
          else close(i, pos === 1 ? (O <= sl ? O : sl) : (O >= sl ? O : sl), beSet ? 'Başa baş stop' : 'Felaket stopu');
        }
        // başa baş: fiyat hedef mesafesinin beF katı kadar lehe gidince stop giriş fiyatına çekilir (sonraki mumdan itibaren)
        if (pos !== 0 && beF > 0 && !beSet && mfe * ep >= beF * dist) { beSet = true; sl = pos === 1 ? (sl === sl ? Math.max(sl, ep) : ep) : (sl === sl ? Math.min(sl, ep) : ep); }
      }
      // 3) mum kapanışında kararlar
      var k = pre.k[i];
      var flipE = V.entry === 'flip';
      var longSig = (flipE ? pre.flipL[i] === 1 : pre.long[i] === 1) && V.side !== 'S' && (!V.spread || pre.slope[i] > 0);
      var shortSig = (flipE ? pre.flipS[i] === 1 : pre.short[i] === 1) && V.side !== 'L' && (!V.spread || pre.slope[i] < 0);
      if (pos === 1) {
        var exitL = V.neutral ? pre.reg[i] !== 1 : pre.reg[i] === -1, ex1L = use1h && pre.reg1h[i] === -1;
        if ((exitL || ex1L) && !shortSig) pendClose = exitL ? (V.neutral && pre.reg[i] === 0 ? 'Lassron nötr' : 'Lassron dönüş') : '1s Lassron dönüş';
        if (!pendClose && V.timeH > 0 && d.t[i] - et >= V.timeH * 3600000) pendClose = 'Süre stopu';
      } else if (pos === -1) {
        var exitS = V.neutral ? pre.reg[i] !== -1 : pre.reg[i] === 1, ex1S = use1h && pre.reg1h[i] === 1;
        if ((exitS || ex1S) && !longSig) pendClose = exitS ? (V.neutral && pre.reg[i] === 0 ? 'Lassron nötr' : 'Lassron dönüş') : '1s Lassron dönüş';
        if (!pendClose && V.timeH > 0 && d.t[i] - et >= V.timeH * 3600000) pendClose = 'Süre stopu';
      }
      if (longSig && pos <= 0) { pend = 1; pendDist = pre.tpDist[i] * tpM; pendTP = V.noTP ? NaN_ : C + pendDist; pendSL = V.cat > 0 ? C - pre.tpDist[i] * V.cat : NaN_; pendFeat = i; }
      else if (shortSig && pos >= 0) { pend = -1; pendDist = pre.tpDist[i] * tpM; pendTP = V.noTP ? NaN_ : C - pendDist; pendSL = V.cat > 0 ? C + pre.tpDist[i] * V.cat : NaN_; pendFeat = i; }
      if (pend !== 0 && pendClose) pendClose = false; // ters sinyal varsa kapanışı giriş emri yapar
    }
    if (pos !== 0) close(N - 1, d.c[N - 1], 'Açık (dönem sonu)');
    return trades;
  }

  // ---------- bir coini baştan sona çalıştır ----------
  var DEFAULT = {
    htf: { fast: 9, slow: 21, atrLen: 60, mult: 0.30, trendLen: 99 },
    rsiLen: 14, rsiLong: 35, rsiShort: 65, atrLen: 14, atrMult: 1.5, rr: 2.0,
    div: { pivot: 5, maxPivots: 10, maxBars: 100, minCount: 2 }, utcPct: 3
  };
  var VARIANTS = [
    { id: 'V0', name: 'v3 aynen', neutral: false, spread: false, timeH: 0, cat: 0, side: 'B' },
    { id: 'V1', name: 'Lassron rengini kaybedince çık', neutral: true, spread: false, timeH: 0, cat: 0, side: 'B' },
    { id: 'V2', name: 'Sadece trend güçlenirken gir', neutral: false, spread: true, timeH: 0, cat: 0, side: 'B' },
    { id: 'V3', name: 'V1 + V2', neutral: true, spread: true, timeH: 0, cat: 0, side: 'B' },
    { id: 'V4', name: 'Süre stopu 12 saat', neutral: false, spread: false, timeH: 12, cat: 0, side: 'B' },
    { id: 'V5', name: 'Felaket stopu 8 x hedef', neutral: false, spread: false, timeH: 0, cat: 8, side: 'B' },
    { id: 'V6', name: 'V3 + süre stopu 12 saat', neutral: true, spread: true, timeH: 12, cat: 0, side: 'B' },
    { id: 'V7', name: 'Sadece long', neutral: false, spread: false, timeH: 0, cat: 0, side: 'L' },
    { id: 'V8', name: 'Sadece short', neutral: false, spread: false, timeH: 0, cat: 0, side: 'S' }
  ];

  function runCoin(sym, m1, k4, btc, opt, k1h) {
    var cfg = opt || DEFAULT, N = m1.c.length, i;
    var hm = htfModel(k4, cfg.htf), idx = htfIndexer(hm.t);
    var bIdx = btc ? htfIndexer(btc.t) : null;
    var di = divIndicators(m1.o, m1.h, m1.l, m1.c, m1.v);
    var dv = divergenceCounts(m1.c, di.list, cfg.div);
    var a1 = atr(m1.h, m1.l, m1.c, cfg.atrLen);
    var pre = { k: new Int32Array(N), reg: new Int8Array(N), long: new Uint8Array(N), short: new Uint8Array(N), slope: new Float64Array(N), tpDist: new Float64Array(N), reg1h: null, flipL: new Uint8Array(N), flipS: new Uint8Array(N) };
    if (k1h && k1h.c.length > 100) {
      var h1 = htfModel(k1h, cfg.htf), i1 = htfIndexer(h1.t, 3600000); pre.reg1h = new Int8Array(N);
      for (var q1 = 0; q1 < N; q1++) { var kk = i1(m1.t[q1]); pre.reg1h[q1] = kk >= 0 ? h1.reg[kk] : 0; }
    }
    var dayOpen = NaN_, dayStart = -1, DAY = 86400000;
    var feats = new Array(N);
    for (i = 0; i < N; i++) {
      var t = m1.t[i], k = idx(t);
      pre.k[i] = k;
      var ds = t - (t % DAY);
      if (ds !== dayStart) { dayStart = ds; dayOpen = (t === ds) ? m1.o[i] : NaN_; }
      if (k < 1 || hm.diff[k] !== hm.diff[k] || hm.ema99[k] !== hm.ema99[k] || hm.mar[k] !== hm.mar[k]) continue;
      var reg = hm.reg[k]; pre.reg[i] = reg;
      pre.slope[i] = hm.diff[k] - hm.diff[k - 1];
      pre.tpDist[i] = a1[i] * cfg.atrMult * cfg.rr;
      var move = dayOpen === dayOpen ? (m1.c[i] - dayOpen) / dayOpen * 100 : NaN_;
      var utcL = move === move && move > -cfg.utcPct, utcS = move === move && move < cfg.utcPct;
      var r = di.rsi[i];
      if (reg === 1 && hm.c[k] > hm.ema99[k] && r < cfg.rsiLong && dv.bull[i] && utcL && a1[i] === a1[i]) pre.long[i] = 1;
      if (reg === -1 && hm.c[k] < hm.ema99[k] && r > cfg.rsiShort && dv.bear[i] && utcS && a1[i] === a1[i]) pre.short[i] = 1;
      if (i > 0 && k !== pre.k[i - 1] && k >= 1 && a1[i] === a1[i]) {
        if (reg === 1 && hm.reg[k - 1] !== 1 && hm.c[k] > hm.ema99[k]) pre.flipL[i] = 1;
        if (reg === -1 && hm.reg[k - 1] !== -1 && hm.c[k] < hm.ema99[k]) pre.flipS[i] = 1;
      }
      if (pre.long[i] || pre.short[i] || pre.flipL[i] || pre.flipS[i]) {
        var bk = bIdx ? bIdx(t) : -1;
        feats[i] = {
          age: reg === 1 ? hm.ageBull[k] : hm.ageBear[k],
          remain: hm.remain[k],
          spread: hm.mar[k] > 0 ? Math.abs(hm.diff[k]) / hm.mar[k] : NaN_,
          slope: (reg === 1 ? 1 : -1) * (hm.diff[k] - hm.diff[k - 1]) / (hm.atr[k] || 1),
          ema99: (hm.c[k] - hm.ema99[k]) / hm.atr[k],
          rsi: r, utc: move, atr1: a1[i] / m1.c[i] * 100, atr4: hm.atr[k] / hm.c[k] * 100,
          tp: pre.tpDist[i] / m1.c[i] * 100,
          btc: (btc && bk >= 0) ? btc.reg[bk] : NaN_, hour: new Date(t).getUTCHours()
        };
      }
    }
    var segCut = m1.t[0] + (m1.t[N - 1] - m1.t[0]) * 2 / 3;
    var all = [];
    for (var vi = 0; vi < VARIANTS.length; vi++) {
      var tr = simulate(m1, pre, VARIANTS[vi], segCut);
      for (var q = 0; q < tr.length; q++) { tr[q].sym = sym; tr[q].sig = tr[q].f; tr[q].f = feats[tr[q].f] || null; all.push(tr[q]); }
    }
    return { trades: all, signals: { long: sumU(pre.long), short: sumU(pre.short) }, bars: N };
  }
  function sumU(a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return s; }

  // ---------- özet istatistik ----------
  function summarize(trades) {
    var n = trades.length, w = 0, sum = 0, gp = 0, gl = 0, worst = 0, eq = 0, peak = 0, dd = 0;
    var s = trades.slice().sort(function (a, b) { return a.xt - b.xt; });
    for (var i = 0; i < n; i++) {
      var r = s[i].ret * 100; sum += r; if (r > 0) { w++; gp += r; } else gl -= r;
      if (r < worst) worst = r; eq += r; if (eq > peak) peak = eq; if (peak - eq > dd) dd = peak - eq;
    }
    return { n: n, win: n ? w / n * 100 : 0, sum: sum, avg: n ? sum / n : 0, pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0), worst: worst, dd: dd };
  }

  return { sma: sma, ema: ema, rma: rma, rsi: rsi, atr: atr, divIndicators: divIndicators, divergenceCounts: divergenceCounts,
    htfModel: htfModel, htfIndexer: htfIndexer, simulate: simulate, runCoin: runCoin, summarize: summarize,
    DEFAULT: DEFAULT, VARIANTS: VARIANTS };
})();
if (typeof module !== 'undefined') module.exports = LAB;
