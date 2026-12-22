// Gelen kutusu: İndirilenler klasöründeki yeni model dosyaları, arşivleri ve klasörleri
// listeler; seçilen rafa taşır, istenirse arşivi açar.
use crate::{catalog::{is_3d, tur}, paths::folder_root, state::*};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::UNIX_EPOCH,
};
use tauri::{AppHandle, Manager, State};
use walkdir::WalkDir;

#[derive(Serialize)]
pub struct Item {
    pub name: String,
    pub size: u64,
    pub mtime: i64,
    pub folder: bool,
    pub archive: bool,
    /// İçindeki 3D dosya sayısı; rar/7z için bilinmiyor (-1).
    pub inner_3d: i64,
}

fn mtime(m: &fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn zip_3d_count(p: &Path) -> i64 {
    let Ok(f) = fs::File::open(p) else { return 0 };
    let Ok(z) = zip::ZipArchive::new(f) else { return 0 };
    z.file_names().filter(|n| is_3d(tur(n))).count() as i64
}

pub fn list(dir: &Path) -> Result<Vec<Item>, String> {
    let rd = fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let mut out = vec![];
    for e in rd.filter_map(Result::ok) {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(m) = e.metadata() else { continue };
        if m.is_dir() {
            let (mut n, mut size) = (0i64, 0u64);
            for w in WalkDir::new(e.path()).into_iter().filter_map(Result::ok).filter(|w| w.file_type().is_file()).take(2000) {
                size += w.metadata().map(|m| m.len()).unwrap_or(0);
                if is_3d(tur(&w.file_name().to_string_lossy())) {
                    n += 1;
                }
            }
            if n > 0 {
                out.push(Item { name, size, mtime: mtime(&m), folder: true, archive: false, inner_3d: n });
            }
            continue;
        }
        let t = tur(&name);
        if is_3d(t) {
            out.push(Item { name, size: m.len(), mtime: mtime(&m), folder: false, archive: false, inner_3d: 0 });
        } else if t == "arsiv" {
            let n = if name.to_lowercase().ends_with(".zip") { zip_3d_count(&e.path()) } else { -1 };
            if n != 0 {
                out.push(Item { name, size: m.len(), mtime: mtime(&m), folder: false, archive: true, inner_3d: n });
            }
        }
    }
    out.sort_by(|a, b| b.mtime.cmp(&a.mtime));
    Ok(out)
}

/// Dosya adında kullanılamayacak karakterleri temizler.
pub fn safe_name(s: &str) -> String {
    let t: String = s.chars().map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { ' ' } else { c }).collect();
    t.trim().trim_end_matches('.').trim().to_string()
}

fn unique(p: PathBuf) -> PathBuf {
    if !p.exists() {
        return p;
    }
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    (2..)
        .map(|i| p.with_file_name(format!("{stem} ({i}){ext}")))
        .find(|c| !c.exists())
        .unwrap()
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    for w in WalkDir::new(from).into_iter().filter_map(Result::ok) {
        let rel = w.path().strip_prefix(from).unwrap();
        let dest = to.join(rel);
        if w.file_type().is_dir() {
            fs::create_dir_all(&dest)?;
        } else {
            fs::copy(w.path(), &dest)?;
        }
    }
    Ok(())
}

/// Aynı diskte yeniden adlandırır, farklı diskler arasında kopyalayıp siler.
fn move_path(from: &Path, to: &Path) -> std::io::Result<()> {
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    if from.is_dir() {
        copy_dir(from, to)?;
        fs::remove_dir_all(from)
    } else {
        fs::copy(from, to)?;
        fs::remove_file(from)
    }
}

fn extract(archive: &Path, into: &Path) -> Result<(), String> {
    if archive.extension().map(|e| e.eq_ignore_ascii_case("zip")).unwrap_or(false) {
        let f = fs::File::open(archive).map_err(|e| e.to_string())?;
        let mut z = zip::ZipArchive::new(f).map_err(|e| e.to_string())?;
        return z.extract(into).map_err(|e| e.to_string());
    }
    // rar / 7z: sistemdeki bsdtar (macOS ve Windows 10+ ile gelir), yoksa 7-Zip.
    let tars: &[&str] = if cfg!(windows) { &[r"C:\Windows\System32\tar.exe", "tar"] } else { &["/usr/bin/tar", "tar"] };
    for t in tars {
        if let Ok(s) = Command::new(t).arg("-xf").arg(archive).arg("-C").arg(into).status() {
            if s.success() {
                return Ok(());
            }
        }
    }
    let sevens: &[&str] = if cfg!(windows) {
        &[r"C:\Program Files\7-Zip\7z.exe", r"C:\Program Files (x86)\7-Zip\7z.exe", "7z"]
    } else {
        &["/opt/homebrew/bin/7zz", "/usr/local/bin/7zz", "7zz", "7z"]
    };
    for z in sevens {
        if let Ok(s) = Command::new(z).arg("x").arg("-y").arg(format!("-o{}", into.display())).arg(archive).status() {
            if s.success() {
                return Ok(());
            }
        }
    }
    Err("Arşiv açılamadı (rar/7z için 7-Zip gerekebilir)".into())
}

#[derive(Serialize)]
pub struct Placed {
    pub path: String,
    pub extracted: bool,
    pub message: String,
}

/// `name` öğesini `root/target` klasörüne taşır; `target` "Kategori[/Seri]/Figür adı" biçimindedir.
pub fn place(downloads: &Path, name: &str, root: &Path, target: &str, extract_it: bool) -> Result<Placed, String> {
    let src = downloads.join(name);
    if !src.exists() || name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err("Dosya bulunamadı".into());
    }
    let mut dest_dir = root.to_path_buf();
    for part in target.split('/').map(safe_name).filter(|p| !p.is_empty()) {
        dest_dir.push(part);
    }
    if !dest_dir.starts_with(root) {
        return Err("Geçersiz hedef".into());
    }
    fs::create_dir_all(&dest_dir).map_err(|e| format!("Klasör oluşturulamadı: {e}"))?;
    let dest = unique(dest_dir.join(name));
    move_path(&src, &dest).map_err(|e| format!("Taşınamadı: {e}"))?;
    let mut placed = Placed { path: dest.display().to_string(), extracted: false, message: String::new() };
    if extract_it && !dest.is_dir() {
        match extract(&dest, &dest_dir) {
            Ok(()) => placed.extracted = true,
            Err(e) => placed.message = e,
        }
    }
    Ok(placed)
}

// ---------- Komutlar ----------

#[derive(Serialize)]
pub struct InboxList {
    pub dir: String,
    pub items: Vec<Item>,
    pub ignored: usize,
}

pub fn ignore_list(db: &Connection) -> Vec<String> {
    db.query_row("SELECT value FROM settings WHERE key='inbox_ignore'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn inbox_list(app: AppHandle) -> Res<InboxList> {
    let dir = app.path().download_dir().map_err(err)?;
    let ignored = ignore_list(&app.state::<AppState>().db.lock().unwrap());
    let d = dir.clone();
    let items = tauri::async_runtime::spawn_blocking(move || list(&d)).await.map_err(err)??;
    let (items, skipped): (Vec<_>, Vec<_>) = items.into_iter().partition(|i| !ignored.contains(&format!("{}|{}", i.name, i.size)));
    Ok(InboxList { dir: dir.display().to_string(), items, ignored: skipped.len() })
}

#[tauri::command]
pub async fn inbox_place(app: AppHandle, name: String, folder_id: i64, target: String, extract: bool) -> Res<Placed> {
    let dir = app.path().download_dir().map_err(err)?;
    let root = folder_root(&app.state::<AppState>().db.lock().unwrap(), folder_id)?;
    if !probe_writable(&root) {
        return Err(READ_ONLY_MSG.into());
    }
    tauri::async_runtime::spawn_blocking(move || place(&dir, &name, &root, &target, extract)).await.map_err(err)?
}

/// `key` ("ad|boyut") yoksayılanlara eklenir; boşsa liste temizlenir (hepsini geri getir).
#[tauri::command]
pub fn inbox_ignore(state: State<AppState>, key: Option<String>) -> Res<()> {
    let db = state.db.lock().unwrap();
    let list = match key {
        Some(k) => {
            let mut l = ignore_list(&db);
            if !l.contains(&k) {
                l.push(k);
            }
            l
        }
        None => vec![],
    };
    db.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('inbox_ignore', ?)", [serde_json::to_string(&list).unwrap()])
        .map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn list_and_place_zip() {
        let base = std::env::temp_dir().join(format!("stl-arsiv-inbox-{}", std::process::id()));
        let (dl, root) = (base.join("dl"), base.join("arsiv"));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&dl).unwrap();
        fs::create_dir_all(&root).unwrap();
        // 3D içeren zip, 3D içermeyen zip, tek STL, STL içeren klasör, alakasız dosya
        let zip_with = |name: &str, inner: &str| {
            let mut z = zip::ZipWriter::new(fs::File::create(dl.join(name)).unwrap());
            z.start_file(inner, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(b"solid x\nendsolid x\n").unwrap();
            z.finish().unwrap();
        };
        zip_with("batman.zip", "batman/head.stl");
        zip_with("belge.zip", "okubeni.txt");
        fs::write(dl.join("vazo.stl"), b"solid v\nendsolid v\n").unwrap();
        fs::create_dir_all(dl.join("Kratos").join("parts")).unwrap();
        fs::write(dl.join("Kratos").join("parts").join("axe.stl"), b"x").unwrap();
        fs::write(dl.join("fatura.pdf"), b"x").unwrap();

        let mut names: Vec<String> = list(&dl).unwrap().into_iter().map(|i| i.name).collect();
        names.sort();
        assert_eq!(names, ["Kratos", "batman.zip", "vazo.stl"]);

        let p = place(&dl, "batman.zip", &root, "DC/Batman Series/Batman", true).unwrap();
        assert!(p.extracted, "{}", p.message);
        assert!(root.join("DC/Batman Series/Batman/batman.zip").exists());
        assert!(root.join("DC/Batman Series/Batman/batman/head.stl").exists());
        assert!(!dl.join("batman.zip").exists());

        place(&dl, "Kratos", &root, "Oyunlar/God of War - Kratos", false).unwrap();
        assert!(root.join("Oyunlar/God of War - Kratos/Kratos/parts/axe.stl").exists());

        // aynı adla ikinci kez: " (2)" eki
        fs::write(dl.join("vazo.stl"), b"x").unwrap();
        place(&dl, "vazo.stl", &root, "Ev", false).unwrap();
        fs::write(dl.join("vazo.stl"), b"y").unwrap();
        place(&dl, "vazo.stl", &root, "Ev", false).unwrap();
        assert!(root.join("Ev/vazo (2).stl").exists());

        assert!(place(&dl, "../dl/fatura.pdf", &root, "x", false).is_err());
        let _ = fs::remove_dir_all(&base);
    }
}
