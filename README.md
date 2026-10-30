# STL Arşivi

Mac ve Windows'ta çalışan, 3D baskı modelleri (STL) için masaüstü arşiv programı. Tauri 2 + three.js ile yazıldı.

## Özellikler

- **Klasör tarama:** Eklediğin klasörleri (alt klasörlerle birlikte) tarar, her STL için boyut (mm) ve üçgen sayısı çıkarır.
- **Küçük resimler:** Her model için otomatik önizleme görseli üretir.
- **3D önizleme:** Modeli döndür (sol tık), kaydır (sağ tık), yakınlaştır (tekerlek).
- **Basım durumu:** Yeni → Basılacak → Basılıyor → Basıldı → Boyandı → Satıldı. Her değişiklik tarihiyle geçmişe yazılır.
- **Etiket, not ve arama:** Ad, etiket ve notlarda arar; durum, etiket ve klasöre göre süzer.
- **Toplu işlem:** ⌘/Ctrl + tık veya Shift + tık ile birden çok model seçip durum ya da etiket ver.
- **Taşınan dosyaları bulur:** Dosyayı başka bir klasöre taşırsan aynı ad ve boyuttaki dosyayı tanır, durum/etiket/notlar kaybolmaz.
- Çift tık modeli varsayılan programda (ör. dilimleyici) açar.

Veriler bilgisayarında kalır: `arsiv.db` (SQLite) ve `thumbs/` klasörü
- Mac: `~/Library/Application Support/com.irfan.stlarsiv/`
- Windows: `%APPDATA%\com.irfan.stlarsiv\`

## Geliştirme

Gerekenler: Node.js 20+, Rust (stable). Windows'ta ayrıca "Microsoft C++ Build Tools" ve WebView2 (Windows 10/11'de hazır gelir).

```bash
npm install
npm run tauri dev      # geliştirme modunda çalıştır
npm run tauri build    # kurulum dosyası üret (çalıştığın işletim sistemi için)
```

## Windows kurulum dosyası

Windows kurulum dosyası (`setup.exe`) Mac'te üretilemez. İki yol var:

1. Projeyi GitHub'a yükle; **Actions → build → Run workflow** ile Mac ve Windows kurulumları birlikte üretilir (`.github/workflows/build.yml`).
2. Bir Windows bilgisayarda yukarıdaki geliştirme adımlarını çalıştır.
