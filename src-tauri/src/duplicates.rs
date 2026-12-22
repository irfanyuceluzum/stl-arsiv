//! Kopya dosya bulucu. Önce veritabanından boyutu aynı olanlar seçilir; diskte doğrulamada
//! dosyaların içeriği karşılaştırılır, böylece yalnızca birebir aynı dosyalar kopya sayılır.
use crate::{paths::*, state::*};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::Instant,
};
use tauri::{AppHandle, Emitter, Manager, State};

const MIN_SIZE: u64 = 100 * 1024;

#[derive(Serialize, Clone)]
pub struct DupFile {
    pub figure_id: i64,
    pub figure: String,
    pub inner: String,
    pub path: String,
    pub tek: bool,
}

#[derive(Serialize)]
pub struct DupGroup {
    pub size: u64,
    pub files: Vec<DupFile>,
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: u64,
}

fn all_files(db: &Connection) -> Res<Vec<(u64, DupFile)>> {
    let mut st = db
        .prepare("SELECT g.id, g.name, g.tek, g.rel, g.files, f.path FROM figures g JOIN folders f ON f.id=g.folder_id WHERE g.missing=0")
        .map_err(err)?;
    let rows = st
        .query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?))
        })
        .map_err(err)?;
    let mut out = vec![];
    // Biri ötekinin içinde olan iki arşiv klasörü aynı dosyayı iki kez listeler: tek say.
    let mut seen = HashSet::new();
    for row in rows {
        let (id, name, tek, rel, files, root) = row.map_err(err)?;
        let loc = FigLoc { root: PathBuf::from(root), rel, tek };
        for (inner, size) in serde_json::from_str::<Vec<(String, u64)>>(&files).unwrap_or_default() {
            if size < MIN_SIZE {
                continue;
            }
            let inner = if tek { String::new() } else { inner };
            let Ok(path) = fig_path(&loc, &inner) else { continue };
            if seen.insert(path.clone()) {
                out.push((size, DupFile { figure_id: id, figure: name.clone(), inner, path: path.display().to_string(), tek }));
            }
        }
    }
    Ok(out)
}

fn groups<K: std::hash::Hash + Eq>(files: Vec<(u64, DupFile)>, key: impl Fn(&(u64, DupFile)) -> Option<K>) -> Vec<Vec<(u64, DupFile)>> {
    let mut m: HashMap<K, Vec<(u64, DupFile)>> = HashMap::new();
    for f in files {
        if let Some(k) = key(&f) {
            m.entry(k).or_default().push(f);
        }
    }
    m.into_values().filter(|v| v.len() > 1).collect()
}

/// Baş, orta ve sondan 64 KB: farklı dosyaları tamamını okumadan ayırır.
fn sample_hash(p: &Path) -> Option<[u8; 16]> {
    const N: u64 = 64 * 1024;
    let mut f = File::open(p).ok()?;
    let len = f.metadata().ok()?.len();
    let mut ctx = md5::Context::new();
    ctx.consume(len.to_le_bytes());
    for at in [0, (len / 2).saturating_sub(N / 2), len.saturating_sub(N)] {
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut buf = vec![];
        f.by_ref().take(N).read_to_end(&mut buf).ok()?;
        ctx.consume(&buf);
    }
    Some(ctx.compute().0)
}

fn full_hash(p: &Path, mut tick: impl FnMut(u64) -> bool) -> Option<[u8; 16]> {
    let mut f = File::open(p).ok()?;
    let mut ctx = md5::Context::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            return Some(ctx.compute().0);
        }
        ctx.consume(&buf[..n]);
        if !tick(n as u64) {
            return None;
        }
    }
}

static CANCEL: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

fn finish(g: Vec<Vec<(u64, DupFile)>>) -> Vec<DupGroup> {
    let mut out: Vec<DupGroup> = g
        .into_iter()
        .map(|mut v| {
            v.sort_by(|a, b| a.1.path.cmp(&b.1.path));
            DupGroup { size: v[0].0, files: v.into_iter().map(|x| x.1).collect() }
        })
        .collect();
    out.sort_by_key(|g| std::cmp::Reverse(g.size * (g.files.len() as u64 - 1)));
    out
}

fn verify(files: Vec<(u64, DupFile)>, mut progress: impl FnMut(u64, u64)) -> Res<Vec<DupGroup>> {
    // Bağlantılar ve farklı yazımlar: aynı fiziksel dosyayı iki kopya sanma.
    let mut real = HashSet::new();
    let files = files.into_iter().filter(|f| std::fs::canonicalize(&f.1.path).is_ok_and(|p| real.insert(p))).collect();
    let mut cand = vec![];
    for g in groups(files, |f| Some(f.0)) {
        if CANCEL.load(Ordering::SeqCst) {
            return Err("iptal".into());
        }
        cand.extend(groups(g, |f| sample_hash(Path::new(&f.1.path))));
    }
    let total: u64 = cand.iter().flatten().map(|f| f.0).sum();
    let mut done = 0;
    let mut out = vec![];
    for g in cand {
        let mut hashed: HashMap<String, [u8; 16]> = HashMap::new();
        for f in &g {
            let h = full_hash(Path::new(&f.1.path), |n| {
                done += n;
                progress(done, total);
                !CANCEL.load(Ordering::SeqCst)
            });
            if CANCEL.load(Ordering::SeqCst) {
                return Err("iptal".into());
            }
            if let Some(h) = h {
                hashed.insert(f.1.path.clone(), h);
            }
        }
        out.extend(groups(g, |f| hashed.get(&f.1.path).copied()));
    }
    Ok(finish(out))
}

/// `on_disk` false: adı ve boyutu aynı olan olası kopyalar (disk gerekmez).
/// true: içerikleri diskte karşılaştırılmış kesin kopyalar.
#[tauri::command]
pub async fn find_duplicates(app: AppHandle, on_disk: bool) -> Res<Vec<DupGroup>> {
    if on_disk && RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Karşılaştırma zaten sürüyor".into());
    }
    CANCEL.store(false, Ordering::SeqCst);
    let r = tauri::async_runtime::spawn_blocking(move || {
        let files = all_files(&app.state::<AppState>().db.lock().unwrap())?;
        if !on_disk {
            let base = |p: &str| p.rsplit(['/', '\\']).next().unwrap_or(p).to_lowercase();
            return Ok(finish(groups(files, |f| Some((f.0, base(&f.1.path))))));
        }
        let mut last = Instant::now();
        verify(files, |done, total| {
            if last.elapsed().as_millis() > 250 {
                let _ = app.emit("dup-progress", Progress { done, total });
                last = Instant::now();
            }
        })
    })
    .await
    .map_err(err);
    if on_disk {
        RUNNING.store(false, Ordering::SeqCst);
    }
    r?
}

#[tauri::command]
pub fn cancel_duplicates() {
    CANCEL.store(true, Ordering::SeqCst);
}

/// Kopyayı silmeden önce saklanacak dosyanın hâlâ yerinde, farklı bir dosya ve aynı içerikte olduğunu doğrular.
fn check_keep(del: &Path, keep: &Path) -> Res<()> {
    let (d, k) = (std::fs::canonicalize(del).map_err(|_| "Silinecek dosya bulunamadı")?, std::fs::canonicalize(keep).map_err(|_| "Saklanacak kopya bulunamadı")?);
    if d == k {
        return Err("İki kayıt da aynı dosyayı gösteriyor".into());
    }
    match (full_hash(&d, |_| true), full_hash(&k, |_| true)) {
        (Some(a), Some(b)) if a == b => Ok(()),
        _ => Err("Dosyalar artık aynı değil; silinmedi".into()),
    }
}

/// Kopyalardan birini Çöp Sepeti'ne taşır; `keep_*` geride kalacak kopyadır.
#[tauri::command]
pub async fn delete_duplicate(app: AppHandle, id: i64, inner: String, keep_id: i64, keep_inner: String) -> Res<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state: State<AppState> = app.state();
        let (loc, keep) = {
            let db = state.db.lock().unwrap();
            (fig_loc(&db, id)?, fig_loc(&db, keep_id)?)
        };
        if inner.is_empty() && !loc.tek {
            return Err("Geçersiz dosya".into());
        }
        let path = fig_path(&loc, &inner)?;
        check_keep(&path, &fig_path(&keep, &keep_inner)?)?;
        if !probe_writable(&loc.root) {
            return Err(READ_ONLY_MSG.into());
        }
        to_trash(&path)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn file(p: &Path) -> (u64, DupFile) {
        (fs::metadata(p).unwrap().len(), DupFile { figure_id: 1, figure: "x".into(), inner: "a".into(), path: p.display().to_string(), tek: false })
    }

    #[test]
    fn only_identical_content_is_duplicate() {
        let d = std::env::temp_dir().join(format!("stl-arsiv-dup-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        let mut data = vec![7u8; 900_000];
        for n in ["a", "b"] {
            fs::write(d.join(n), &data).unwrap();
        }
        // Örneklenen bölgelerin dışında tek bayt farklı: örnek özet aynı, içerik değil.
        data[200_000] = 9;
        fs::write(d.join("c"), &data).unwrap();
        assert_eq!(sample_hash(&d.join("a")), sample_hash(&d.join("c")));
        // "a" iki kez listelenmiş olsa da tek dosyadır.
        let g = verify(["a", "a", "b", "c"].iter().map(|n| file(&d.join(n))).collect(), |_, _| {}).unwrap();
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].files.len(), 2);
        assert!(check_keep(&d.join("a"), &d.join("b")).is_ok());
        assert!(check_keep(&d.join("a"), &d.join("a")).is_err());
        assert!(check_keep(&d.join("a"), &d.join("c")).is_err());
        fs::remove_dir_all(&d).unwrap();
    }
}
