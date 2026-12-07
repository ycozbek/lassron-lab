# Lassron v3 test laboratuvarı

Bu dal Amazon paneliyle ilgisizdir; `main` dalına ve Amazon koduna dokunmaz.

Lassron v3 stratejisini Binance Futures'taki USDT coinlerinin 1 dakikalık verisiyle, 1 yıl geriye dönük test eder.
Test GitHub'ın sunucularında çalışır; sonuçlar `results/` klasörüne yazılır.

- Veri: Binance'in herkese açık veri arşivi (data.binance.vision).
- Maliyet: komisyon giriş %0,05 + çıkış %0,05, gerçek funding geçmişi.
- Bot taklidi: aynı anda en fazla 3 işlem, işlem başı 10 USD, kaldıraç 1.
- Kod yalnızca Node.js'in kendi modüllerini kullanır; harici paket yoktur.
