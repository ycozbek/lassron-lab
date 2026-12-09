// Test planı: dönem ve coin listesi. Çıktı: work/plan.json + GitHub çıktıları (ok, shards).
'use strict';
const fs = require('fs');
const path = require('path');
const C = require('./common');

(async () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'run.json'), 'utf8'));
  fs.mkdirSync('work', { recursive: true });
  const now = Date.now();
  const end = cfg.end ? Date.parse(cfg.end) : now - (now % C.DAY);            // bugün 00:00 UTC (dün dahil)
  const start = end - cfg.days * C.DAY;
  const log = [];
  let syms = null, method = '';

  // 1) Binance'in resmi listesi (sunucu ABD'deyse erişim engelli olabilir). allListed: listeden çıkmışlar dahil arşivdeki tüm USDT coinleri
  if (!cfg.allListed) try {
    const res = await fetch(`${C.API}/fapi/v1/exchangeInfo`, { signal: AbortSignal.timeout(20000) });
    if (res.ok) {
      const j = await res.json();
      syms = j.symbols.filter(s => s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' && s.status === 'TRADING').map(s => s.symbol);
      method = 'Binance exchangeInfo';
    } else log.push('exchangeInfo HTTP ' + res.status);
  } catch (e) { log.push('exchangeInfo erişilemedi: ' + e.message); }

  // 2) Arşivin dizin listesi + dünün günlük dosyası olan coinler (= hâlâ işlem gören)
  if (!syms) {
    const cands = []; let marker = '';
    for (let g = 0; g < 20; g++) {
      const url = `${process.env.LIST_BASE || 'https://s3-ap-northeast-1.amazonaws.com/data.binance.vision'}?delimiter=/&prefix=data/futures/um/daily/klines/${marker ? '&marker=' + encodeURIComponent(marker) : ''}`;
      const b = await C.get(url); if (!b) break;
      const x = b.toString('utf8');
      for (const m of x.matchAll(/<Prefix>data\/futures\/um\/daily\/klines\/([^/<]+)\/<\/Prefix>/g)) cands.push(m[1]);
      const nm = x.match(/<NextMarker>([^<]+)<\/NextMarker>/);
      if (!/<IsTruncated>true<\/IsTruncated>/.test(x) || !nm) break;
      marker = nm[1];
    }
    const usdt = cands.filter(s => /^[A-Z0-9]+USDT$/.test(s));
    const day = C.ymd(end - 2 * C.DAY);
    if (cfg.allListed) { syms = usdt; method = `arşiv listesi (listeden çıkmışlar dahil ${usdt.length} USDT sembolü)`; }
    else {
      const ok = await C.pool(usdt, 16, async s => !!(await C.get(`${C.ARCH}/data/futures/um/daily/klines/${s}/1m/${s}-1m-${day}.zip`)));
      syms = usdt.filter((_, i) => ok[i]);
      method = `arşiv listesi (${usdt.length} USDT sembolünden ${day} günü verisi olanlar)`;
    }
  }
  if (!syms.includes('BTCUSDT')) syms.unshift('BTCUSDT');

  // Arşive erişim denemesi
  const probe = await C.get(`${C.ARCH}/data/futures/um/monthly/klines/BTCUSDT/4h/BTCUSDT-4h-${C.monthsBetween(start, end)[0].y}-${String(C.monthsBetween(start, end)[0].m).padStart(2, '0')}.zip`).catch(e => null);
  const ok = !!probe && syms.length > 0;
  const shards = Math.max(1, Math.min(cfg.shards || 16, Math.ceil(syms.length / 8)));
  const plan = { created: new Date().toISOString(), start, end, days: cfg.days, cut: start + (end - start) * 2 / 3, syms, method, shards, archiveOk: !!probe, log, cfg };
  fs.writeFileSync('work/plan.json', JSON.stringify(plan, null, 1));
  console.log(`dönem ${new Date(start).toISOString()} → ${new Date(end).toISOString()} · ${syms.length} coin (${method}) · arşiv ${probe ? 'açık' : 'KAPALI'} · ${shards} parça`);
  if (log.length) console.log(log.join('\n'));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `ok=${ok}\nshards=${JSON.stringify(Array.from({ length: shards }, (_, i) => i))}\n`);
})().catch(e => {
  fs.mkdirSync('work', { recursive: true });
  fs.writeFileSync('work/plan.json', JSON.stringify({ error: String(e && e.stack || e) }));
  console.error(e);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'ok=false\nshards=[0]\n');
});
