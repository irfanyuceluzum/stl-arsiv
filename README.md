# STL Arşivi

Mac ve Windows'ta çalışan, 3D baskı figürleri için masaüstü arşiv programı. Tauri 2 + three.js ile yazıldı.
Elements diskindeki eski "Figür Arşivi" (HTML + PowerShell) uygulamasının yerini alır; onun verilerini ilk taramada içe aktarır.

## Arşiv yapısı

Arşiv klasörünü (ör. harici diskin kökü) eklediğinde:

- Her üst klasör bir **raf** (kategori) olur: DC, Marvel, Anime, Oyunlar…
- Raftaki her alt klasör bir **figür**dür; içindeki STL, Lychee, Chitubox, görsel ve arşiv dosyaları figürün parçalarıdır.
- Yalnızca figür klasörleri içeren klasörler **seri** sayılır (ör. `Anime/Death Note/Ryuk`).
- Rafın içinde doğrudan duran dosyalar ve `Ev-Dekor ve Karışık` rafındaki her 3D dosya tek başına kayıt olur.
- `stl basılacak` ve `Siteye Hazırlanacak Baskılar` klasörlerindeki figürler bu iş etiketini taşır.
- Kökteki `_arsiv/atla.txt` dosyasına yazılan klasörler taranmaz; sistem ve gizli klasörler zaten atlanır.

## Özellikler

- **Raflar, seriler, favoriler**, baskı durumuna ve etikete göre süzme; ad, seri, not, etiket ve **dosya adı** içinde arama (`/` kısayolu).
- **Filtreler:** görseli olan/olmayan, destekli/desteksiz dosyası olan, açılmamış arşiv, notu olan.
- **Kapak:** klasördeki görseller, 3MF küçük resmi, internette görsel arama (Bing, olmazsa DuckDuckGo) ya da bilgisayardan sürükle-bırak/yapıştır. Eklenen kapaklar uygulamanın veri klasöründe tutulur; arşiv diski salt okunur olsa da çalışır.
- **Önizleme:** görseli olmayan figürlerin STL'lerinden önizleme çizer (küçükler kendiliğinden, büyükler "Eksik önizlemeleri çiz" ile). 3D görüntüleyicide döndür, "Dik çevir", "Önizleme yap".
- **Baskı durumu:** Yeni → Basılacak → Basılıyor → Basıldı → Boyandı → Satışta → Satıldı, tarihli geçmişle.
- **Baskı hesabı:** desteksiz ana parça seti otomatik seçilir (değiştirilebilir); ölçek ve doluluk/duvar kalınlığına göre reçine (ml), ağırlık, maliyet (₺), boy ve yazıcı tablasına sığma kontrolü. Ölçümler saklanır, kartta boy (cm) görünür. Yazıcı ve reçine fiyatı "Baskı ayarları"ndan.
- **Gelen kutusu:** İndirilenler klasöründeki yeni STL/3MF/arşiv/klasörleri gösterir, hangi rafa ve figüre gideceğini önerir, taşır ve istenirse arşivi açar (zip yerleşik; rar/7z için sistemdeki `tar` ya da 7-Zip).
- **Toplu işlem:** ⌘/Ctrl + tık veya Shift + tık ile birden çok kayda durum, etiket, favori.
- **Listeyi indir:** görünen listeyi Türkçe Excel'e uygun CSV olarak kaydeder.
- **Taşınan klasörler:** figür klasörünü başka rafa taşır ya da üst klasörünü değiştirirsen, aynı adlı yeni kayda durum/not/kapak/etiketler aktarılır.
- **Yavaş diskler:** tarama sırasında kayıtlar bulundukça görünür; takılı olmayan disk bildirilir ve içindeki kayıtlar korunur.

## Eski Figür Arşivi'nden geçiş

Kökte `_arsiv/kullanici.json` varsa ilk taramada içindeki **durum, not, favori, kapak, ölçü ve parça seçimleri**, baskı ayarları ve gelen kutusunda yoksayılanlar aktarılır. Figür kimlikleri eski uygulamayla aynı hesaplandığından eşleşme birebirdir. Eski `_arsiv/onizleme/` önizlemeleri de gösterilir. Eski dosyalara dokunulmaz.

Veriler bilgisayarında kalır: `arsiv.db` (SQLite), `thumbs/` ve `covers/` klasörleri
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
