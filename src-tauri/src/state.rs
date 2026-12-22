//! Uygulama durumu ve her modülün kullandığı küçük yardımcılar.
use rusqlite::Connection;
use std::{collections::HashMap, fs, path::{Path, PathBuf}, sync::Mutex, time::{SystemTime, UNIX_EPOCH}};

pub struct AppState {
    pub db: Mutex<Connection>,
    /// Uygulamanın veri klasörü.
    pub data: PathBuf,
    /// Uygulamanın çizdiği önizlemeler ve 3MF küçük resimleri.
    pub thumbs: PathBuf,
    /// Bilgisayardan ya da internetten eklenen kapaklar (arşiv diski salt okunur olabilir).
    pub covers: PathBuf,
    /// Arşiv klasörüne yazılabiliyor mu (macOS NTFS diskleri salt okunur bağlar). Taramada güncellenir.
    pub writable: Mutex<HashMap<String, bool>>,
}

pub const READ_ONLY_MSG: &str = "Bu disk salt okunur: macOS NTFS biçimli diskleri yalnızca okuyabilir. \
Silme ve yerleştirme için diski Windows'ta kullan, Mac'e NTFS yazma sürücüsü kur ya da diski exFAT'a çevir.";

/// Klasöre gerçekten yazılabildiğini küçük bir deneme dosyasıyla sınar.
pub fn probe_writable(root: &Path) -> bool {
    let p = root.join(".stl-arsiv-yazma-testi");
    match fs::write(&p, b"") {
        Ok(()) => {
            let _ = fs::remove_file(&p);
            true
        }
        Err(_) => false,
    }
}

pub fn is_writable(state: &AppState, root: &Path) -> bool {
    let key = root.display().to_string();
    if let Some(w) = state.writable.lock().unwrap().get(&key) {
        return *w;
    }
    let w = probe_writable(root);
    state.writable.lock().unwrap().insert(key, w);
    w
}

/// Çöp Sepeti'ne / Geri Dönüşüm Kutusu'na taşır.
pub fn to_trash(path: &Path) -> Res<()> {
    #[allow(unused_mut)]
    let mut ctx = trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        // Finder yöntemi "Geri koy" sağlar ama Finder'ı yönetme izni ister; bu yöntem izin istemez.
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        ctx.set_delete_method(DeleteMethod::NsFileManager);
    }
    ctx.delete(path).map_err(|e| format!("Çöp Sepeti'ne taşınamadı: {e}"))
}

pub type Res<T> = Result<T, String>;

pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writable_probe_leaves_nothing() {
        let d = std::env::temp_dir().join(format!("stl-arsiv-probe-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        assert!(probe_writable(&d));
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0, "deneme dosyası silinmeli");
        fs::remove_dir_all(&d).unwrap();
        assert!(!probe_writable(&d.join("yok")));
    }

    /// Gerçek diskle: cargo test -- --ignored disk --nocapture
    #[test]
    #[ignore]
    fn disk_readonly_and_trash() {
        let ro = Path::new("/Volumes/Elements");
        if ro.exists() {
            println!("Elements yazılabilir mi: {}", probe_writable(ro));
            assert!(!ro.join(".stl-arsiv-yazma-testi").exists());
        }
        let d = std::env::temp_dir().join("STL Arsivi silme testi");
        fs::create_dir_all(d.join("parts")).unwrap();
        fs::write(d.join("parts").join("kafa.stl"), b"solid x\nendsolid x\n").unwrap();
        to_trash(&d).unwrap();
        assert!(!d.exists());
        println!("Çöp Sepeti'ne taşındı");
    }
}
