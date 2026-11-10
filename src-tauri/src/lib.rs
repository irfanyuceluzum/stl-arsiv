mod catalog;
mod inbox;
mod stl;
mod web;

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

const STATUSES: &[&str] = &["yeni", "basilacak", "basiliyor", "basildi", "boyandi", "satista", "satildi"];

struct AppState {
    db: Mutex<Connection>,
    /// Uygulamanın çizdiği önizlemeler ve 3MF küçük resimleri.
    thumbs: PathBuf,
    /// Bilgisayardan ya da internetten eklenen kapaklar (arşiv diski salt okunur olabilir).
    covers: PathBuf,
    /// Arşiv klasörüne yazılabiliyor mu (macOS NTFS diskleri salt okunur bağlar). Taramada güncellenir.
    writable: Mutex<HashMap<String, bool>>,
}

const READ_ONLY_MSG: &str = "Bu disk salt okunur: macOS NTFS biçimli diskleri yalnızca okuyabilir. \
Silme ve yerleştirme için diski Windows'ta kullan, Mac'e NTFS yazma sürücüsü kur ya da diski exFAT'a çevir.";

/// Klasöre gerçekten yazılabildiğini küçük bir deneme dosyasıyla sınar.
fn probe_writable(root: &Path) -> bool {
    let p = root.join(".stl-arsiv-yazma-testi");
    match fs::write(&p, b"") {
        Ok(()) => {
            let _ = fs::remove_file(&p);
            true
        }
        Err(_) => false,
    }
}

fn is_writable(state: &AppState, root: &Path) -> bool {
    let key = root.display().to_string();
    if let Some(w) = state.writable.lock().unwrap().get(&key) {
        return *w;
    }
    let w = probe_writable(root);
    state.writable.lock().unwrap().insert(key, w);
    w
}

type Res<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS folders(
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  legacy_imported INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS figures(
  id INTEGER PRIMARY KEY,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  rel TEXT NOT NULL,
  name TEXT NOT NULL,
  kategori TEXT NOT NULL DEFAULT '',
  seri TEXT NOT NULL DEFAULT '',
  is_tag TEXT NOT NULL DEFAULT '',
  tek INTEGER NOT NULL DEFAULT 0,
  parca INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  types TEXT NOT NULL DEFAULT '{}',
  destekli INTEGER NOT NULL DEFAULT 0,
  desteksiz INTEGER NOT NULL DEFAULT 0,
  images TEXT NOT NULL DEFAULT '[]',
  files TEXT NOT NULL DEFAULT '[]',
  file_count INTEGER NOT NULL DEFAULT 0,
  stl_count INTEGER NOT NULL DEFAULT 0,
  stl_size INTEGER NOT NULL DEFAULT 0,
  mf3 INTEGER NOT NULL DEFAULT 0,
  legacy_preview INTEGER NOT NULL DEFAULT 0,
  preview_ver INTEGER NOT NULL DEFAULT 0,
  cover TEXT NOT NULL DEFAULT '',
  cover_ver INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'yeni',
  status_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  fav INTEGER NOT NULL DEFAULT 0,
  ml REAL,
  h REAL,
  part_sel TEXT,
  missing INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0,
  added_gen INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(folder_id, rel)
);
CREATE INDEX IF NOT EXISTS figures_uid ON figures(folder_id, uid);
CREATE TABLE IF NOT EXISTS tags(
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS figure_tags(
  figure_id INTEGER NOT NULL REFERENCES figures(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY(figure_id, tag_id)
);
CREATE TABLE IF NOT EXISTS status_log(
  id INTEGER PRIMARY KEY,
  figure_id INTEGER NOT NULL REFERENCES figures(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS stl_cache(
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
";

/// v1 her STL'yi ayrı model olarak tutuyordu; v2'de birim figür klasörü.
/// v1'de kullanıcı verisi (durum/not/etiket) tutulmadığından eski tablolar atılır, klasörler kalır.
fn migrate(db: &Connection) -> rusqlite::Result<()> {
    let v: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if v < 2 {
        db.execute_batch(
            "PRAGMA foreign_keys = OFF;
             DROP TABLE IF EXISTS model_tags;
             DROP TABLE IF EXISTS status_log;
             DROP TABLE IF EXISTS models;
             PRAGMA foreign_keys = ON;",
        )?;
        let has_folders: bool = db.prepare("SELECT 1 FROM sqlite_master WHERE name='folders'")?.exists([])?;
        if has_folders {
            let has_col: bool = db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name='legacy_imported'")?.exists([])?;
            if !has_col {
                db.execute_batch("ALTER TABLE folders ADD COLUMN legacy_imported INTEGER NOT NULL DEFAULT 0;")?;
            }
        }
    }
    db.execute_batch(SCHEMA)?;
    db.execute_batch("PRAGMA user_version = 2;")?;
    Ok(())
}

// ---------- Yol yardımcıları ----------

fn join_rel(root: &Path, rel: &str) -> PathBuf {
    let mut p = root.to_path_buf();
    for part in rel.split('/').filter(|s| !s.is_empty()) {
        p.push(part);
    }
    p
}

fn safe_rel(rel: &str) -> bool {
    Path::new(rel).components().all(|c| matches!(c, Component::Normal(_)))
}

fn folder_root(db: &Connection, folder_id: i64) -> Res<PathBuf> {
    db.query_row("SELECT path FROM folders WHERE id=?", [folder_id], |r| r.get::<_, String>(0))
        .map(PathBuf::from)
        .map_err(err)
}

struct FigLoc {
    root: PathBuf,
    rel: String,
    tek: bool,
}

fn fig_loc(db: &Connection, id: i64) -> Res<FigLoc> {
    db.query_row(
        "SELECT f.path, g.rel, g.tek FROM figures g JOIN folders f ON f.id=g.folder_id WHERE g.id=?",
        [id],
        |r| Ok(FigLoc { root: PathBuf::from(r.get::<_, String>(0)?), rel: r.get(1)?, tek: r.get::<_, i64>(2)? != 0 }),
    )
    .map_err(err)
}

/// Figürün içindeki bir dosyanın tam yolu. `inner` boşsa figürün kendisi (tek dosya ya da klasör).
fn fig_path(loc: &FigLoc, inner: &str) -> Res<PathBuf> {
    if !safe_rel(&loc.rel) || (!inner.is_empty() && !safe_rel(inner)) {
        return Err("geçersiz yol".into());
    }
    let base = join_rel(&loc.root, &loc.rel);
    Ok(if loc.tek || inner.is_empty() { base } else { join_rel(&base, inner) })
}

fn mf3_thumb(thumbs: &Path, folder_id: i64, uid: &str) -> PathBuf {
    thumbs.join(format!("3mf_{folder_id}_{uid}.png"))
}

fn preview_thumb(thumbs: &Path, id: i64) -> PathBuf {
    thumbs.join(format!("{id}.png"))
}

// ---------- Klasörler ----------

#[derive(Serialize)]
struct Folder {
    id: i64,
    path: String,
    count: i64,
    reachable: bool,
    writable: bool,
}

#[tauri::command]
fn list_folders(state: State<AppState>) -> Res<Vec<Folder>> {
    let db = state.db.lock().unwrap();
    let mut st = db
        .prepare("SELECT f.id, f.path, (SELECT COUNT(*) FROM figures g WHERE g.folder_id=f.id AND g.missing=0) FROM folders f ORDER BY f.path")
        .map_err(err)?;
    let rows: Vec<(i64, String, i64)> = st
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(err)?
        .collect::<Result<_, _>>()
        .map_err(err)?;
    drop(st);
    drop(db);
    Ok(rows
        .into_iter()
        .map(|(id, path, count)| {
            let reachable = Path::new(&path).is_dir();
            let writable = reachable && is_writable(&state, Path::new(&path));
            Folder { id, path, count, reachable, writable }
        })
        .collect())
}

#[tauri::command]
fn add_folder(app: AppHandle, state: State<AppState>, path: String) -> Res<()> {
    let _ = app.asset_protocol_scope().allow_directory(&path, true);
    let db = state.db.lock().unwrap();
    db.execute("INSERT OR IGNORE INTO folders(path) VALUES(?)", [path]).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn remove_folder(state: State<AppState>, id: i64) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM folders WHERE id=?", [id]).map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM figure_tags)", []).map_err(err)?;
    Ok(())
}

// ---------- Tarama ----------

#[derive(Serialize, Default)]
struct ScanSummary {
    added: i64,
    moved: i64,
    missing: i64,
    total: i64,
    imported: i64,
    unreachable: Vec<String>,
}

#[derive(Serialize, Clone)]
struct ScanProgress {
    folder: String,
    found: usize,
    current: String,
}

fn read_skip_list(root: &Path) -> Vec<String> {
    fs::read_to_string(root.join("_arsiv").join("atla.txt"))
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim().trim_start_matches('\u{feff}').trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(String::from)
        .collect()
}

fn upsert(db: &Connection, folder_id: i64, scan_gen: i64, e: &catalog::Entry, mf3: bool, legacy: bool) -> rusqlite::Result<bool> {
    let existed: bool = db.prepare("SELECT 1 FROM figures WHERE folder_id=? AND rel=?")?.exists(params![folder_id, e.rel])?;
    let stls = || e.files.iter().filter(|f| catalog::tur(&f.0) == "stl");
    db.execute(
        "INSERT INTO figures(folder_id, uid, rel, name, kategori, seri, is_tag, tek, parca, size, mtime, types, destekli, desteksiz,
                             images, files, file_count, stl_count, stl_size, mf3, legacy_preview, missing, seen, added_gen)
         VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,0,?22,?22)
         ON CONFLICT(folder_id, rel) DO UPDATE SET
           uid=excluded.uid, name=excluded.name, kategori=excluded.kategori, seri=excluded.seri, is_tag=excluded.is_tag,
           tek=excluded.tek, parca=excluded.parca, size=excluded.size, mtime=excluded.mtime, types=excluded.types,
           destekli=excluded.destekli, desteksiz=excluded.desteksiz, images=excluded.images, files=excluded.files,
           file_count=excluded.file_count, stl_count=excluded.stl_count, stl_size=excluded.stl_size, mf3=excluded.mf3,
           legacy_preview=excluded.legacy_preview, missing=0, seen=excluded.seen",
        params![
            folder_id,
            catalog::uid(&e.rel),
            e.rel,
            e.name,
            e.kategori,
            e.seri,
            e.is_tag,
            e.tek,
            e.parca,
            e.size as i64,
            e.mtime,
            serde_json::to_string(&e.types).unwrap(),
            e.destekli,
            e.desteksiz,
            serde_json::to_string(&e.images).unwrap(),
            serde_json::to_string(&e.files).unwrap(),
            e.files.len() as i64,
            stls().count() as i64,
            stls().map(|f| f.1).sum::<u64>() as i64,
            mf3,
            legacy,
            scan_gen
        ],
    )?;
    Ok(!existed)
}

fn has_user_data(db: &Connection, id: i64) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT status<>'yeni' OR notes<>'' OR fav=1 OR cover<>'' OR ml IS NOT NULL OR part_sel IS NOT NULL
                OR EXISTS(SELECT 1 FROM figure_tags WHERE figure_id=figures.id)
         FROM figures WHERE id=?",
        [id],
        |r| r.get(0),
    )
}

/// Kullanıcı verisini bir figürden ötekine taşır ve eskisini siler (klasör taşınınca/yeniden adlandırılınca).
fn transfer(db: &Connection, old: i64, new: i64, old_rel: &str, new_rel: &str) -> rusqlite::Result<()> {
    let cover: String = db.query_row("SELECT cover FROM figures WHERE id=?", [old], |r| r.get(0))?;
    let cover = match cover.strip_prefix("rel:") {
        Some(p) if p.starts_with(&format!("{old_rel}/")) => format!("rel:{new_rel}{}", &p[old_rel.len()..]),
        _ => cover,
    };
    db.execute(
        "UPDATE figures SET (status, status_at, notes, fav, cover_ver, ml, h, part_sel) =
           (SELECT status, status_at, notes, fav, cover_ver, ml, h, part_sel FROM figures WHERE id=?1), cover=?3
         WHERE id=?2",
        params![old, new, cover],
    )?;
    db.execute("UPDATE OR IGNORE figure_tags SET figure_id=? WHERE figure_id=?", params![new, old])?;
    db.execute("UPDATE status_log SET figure_id=? WHERE figure_id=?", params![new, old])?;
    db.execute("DELETE FROM figures WHERE id=?", [old])?;
    Ok(())
}

/// Bu taramada kaybolan, kullanıcı verisi olan figürleri; aynı adla yeni eklenen tek bir figüre aktarır.
fn migrate_orphans(db: &Connection, folder_id: i64, scan_gen: i64) -> rusqlite::Result<i64> {
    let gone: Vec<(i64, String)> = db
        .prepare("SELECT id, rel FROM figures WHERE folder_id=? AND missing=1")?
        .query_map([folder_id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let fresh: Vec<(i64, String)> = db
        .prepare("SELECT id, rel FROM figures WHERE folder_id=? AND missing=0 AND added_gen=?")?
        .query_map(params![folder_id, scan_gen], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let last = |r: &str| r.rsplit('/').next().unwrap_or(r).to_lowercase();
    let mut n = 0;
    for (old, old_rel) in gone {
        if !has_user_data(db, old)? {
            continue;
        }
        let m: Vec<&(i64, String)> = fresh.iter().filter(|(_, r)| last(r) == last(&old_rel)).collect();
        if let [(new, new_rel)] = m.as_slice() {
            transfer(db, old, *new, &old_rel, new_rel)?;
            n += 1;
        }
    }
    Ok(n)
}

/// Eski "Figür Arşivi"nin kök/_arsiv/kullanici.json dosyasındaki durum, not, kapak ve ölçüleri alır.
fn import_legacy(db: &Connection, folder_id: i64, root: &Path) -> Res<i64> {
    let Ok(text) = fs::read_to_string(root.join("_arsiv").join("kullanici.json")) else { return Ok(0) };
    let data: HashMap<String, Value> = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(err)?;
    let mut n = 0;
    for (key, v) in &data {
        match key.as_str() {
            "__ayar" => {
                db.execute("INSERT OR IGNORE INTO settings(key, value) VALUES('print', ?)", [v.to_string()]).map_err(err)?;
                continue;
            }
            "__gelenYok" => {
                db.execute("INSERT OR IGNORE INTO settings(key, value) VALUES('inbox_ignore', ?)", [v["liste"].to_string()])
                    .map_err(err)?;
                continue;
            }
            k if k.starts_with("__") => continue,
            _ => {}
        }
        let mut id: Option<i64> = db
            .query_row("SELECT id FROM figures WHERE folder_id=? AND uid=? AND missing=0", params![folder_id, key], |r| r.get(0))
            .optional()
            .map_err(err)?;
        if id.is_none() {
            // Kimlik değişmişse (klasör taşınmış) son klasör adıyla tek eşleşmeyi dene.
            if let Some(yol) = v["yol"].as_str().map(catalog::local_form) {
                let last = yol.rsplit('/').next().unwrap_or(&yol);
                let ids: Vec<i64> = db
                    .prepare("SELECT id FROM figures WHERE folder_id=?1 AND missing=0 AND (rel=?2 OR rel LIKE '%/' || ?2)")
                    .map_err(err)?
                    .query_map(params![folder_id, last], |r| r.get(0))
                    .map_err(err)?
                    .collect::<Result<_, _>>()
                    .map_err(err)?;
                if ids.len() == 1 {
                    id = Some(ids[0]);
                }
            }
        }
        let Some(id) = id else { continue };
        if has_user_data(db, id).map_err(err)? {
            continue; // yeni uygulamada zaten düzenlenmiş: dokunma
        }
        let status = match v["durum"].as_str() {
            Some(s) if STATUSES.contains(&s) => s,
            _ => "yeni",
        };
        let cover = match v["kapak"].as_str() {
            Some(k) if k.starts_with("http") => format!("url:{k}"),
            Some(k) if !k.is_empty() && safe_rel(k) => format!("rel:{}", catalog::local_form(k)),
            _ => String::new(),
        };
        let part_sel = v.get("olcuSecim").filter(|x| x.is_array()).map(|x| x.to_string());
        db.execute(
            "UPDATE figures SET status=?, notes=?, fav=?, cover=?, ml=?, h=?, part_sel=? WHERE id=?",
            params![
                status,
                v["not"].as_str().unwrap_or(""),
                v["fav"].as_bool().unwrap_or(false),
                cover,
                v["olcu"]["ml"].as_f64(),
                v["olcu"]["h"].as_f64(),
                part_sel,
                id
            ],
        )
        .map_err(err)?;
        if status != "yeni" {
            db.execute("INSERT INTO status_log(figure_id, status) VALUES(?,?)", params![id, status]).map_err(err)?;
        }
        n += 1;
    }
    db.execute("UPDATE folders SET legacy_imported=1 WHERE id=?", [folder_id]).map_err(err)?;
    Ok(n)
}

fn scan_blocking(app: &AppHandle) -> Res<ScanSummary> {
    let state = app.state::<AppState>();
    let mut sum = ScanSummary::default();
    let scan_gen = now_ms();

    let folders: Vec<(i64, String, bool)> = {
        let db = state.db.lock().unwrap();
        let mut st = db.prepare("SELECT id, path, legacy_imported FROM folders").map_err(err)?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? != 0))).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)?
    };

    for (folder_id, root_s, imported) in folders {
        let root = PathBuf::from(&root_s);
        // Takılı olmayan disk ya da izin verilmeyen klasör: atla, içindeki kayıtlara dokunma.
        if fs::read_dir(&root).is_err() {
            sum.unreachable.push(root_s);
            continue;
        }
        let _ = app.asset_protocol_scope().allow_directory(&root, true);
        state.writable.lock().unwrap().insert(root_s.clone(), probe_writable(&root));
        let legacy = catalog::legacy_previews(&root);
        let scanner = catalog::Scanner { root: &root, skip: read_skip_list(&root) };
        let found = std::cell::Cell::new(0usize);
        let mut last_progress = Instant::now();
        let mut last_batch = Instant::now();
        let mut failed: Option<String> = None;
        let mut added = 0i64;

        scanner.run(
            |e| {
                if failed.is_some() {
                    return;
                }
                found.set(found.get() + 1);
                let uid = catalog::uid(&e.rel);
                let mf3 = match &e.first_3mf {
                    Some(mf) if e.images.is_empty() || e.tek => catalog::extract_3mf_thumb(mf, &mf3_thumb(&state.thumbs, folder_id, &uid)),
                    _ => false,
                };
                let db = state.db.lock().unwrap();
                match upsert(&db, folder_id, scan_gen, &e, mf3, legacy.contains(&uid)) {
                    Ok(true) => added += 1,
                    Ok(false) => {}
                    Err(x) => failed = Some(x.to_string()),
                }
                drop(db);
                if last_batch.elapsed().as_millis() > 1500 {
                    let _ = app.emit("scan-batch", ());
                    last_batch = Instant::now();
                }
            },
            |cur| {
                if last_progress.elapsed().as_millis() > 200 {
                    let _ = app.emit("scan-progress", ScanProgress { folder: root_s.clone(), found: found.get(), current: cur.to_string() });
                    last_progress = Instant::now();
                }
            },
        );
        if let Some(f) = failed {
            return Err(f);
        }
        sum.added += added;

        let db = state.db.lock().unwrap();
        db.execute("UPDATE figures SET missing=1 WHERE folder_id=? AND seen<>?", params![folder_id, scan_gen]).map_err(err)?;
        let moved = migrate_orphans(&db, folder_id, scan_gen).map_err(err)?;
        sum.moved += moved;
        sum.added -= moved;
        if !imported {
            sum.imported += import_legacy(&db, folder_id, &root)?;
        }
        drop(db);
        let _ = app.emit("scan-progress", ScanProgress { folder: root_s.clone(), found: found.get(), current: String::new() });
    }

    let db = state.db.lock().unwrap();
    sum.missing = db.query_row("SELECT COUNT(*) FROM figures WHERE missing=1", [], |r| r.get(0)).map_err(err)?;
    sum.total = db.query_row("SELECT COUNT(*) FROM figures WHERE missing=0", [], |r| r.get(0)).map_err(err)?;
    Ok(sum)
}

#[tauri::command]
async fn scan_all(app: AppHandle) -> Res<ScanSummary> {
    tauri::async_runtime::spawn_blocking(move || scan_blocking(&app)).await.map_err(err)?
}

// ---------- Figürler ----------

#[derive(Serialize)]
struct Figure {
    id: i64,
    folder_id: i64,
    uid: String,
    rel: String,
    name: String,
    kategori: String,
    seri: String,
    is_tag: String,
    tek: bool,
    parca: bool,
    size: i64,
    mtime: i64,
    types: Value,
    destekli: bool,
    desteksiz: bool,
    /// Görüntülenecek adaylar sırasıyla (tam yol ya da http adresi): kapak, önizleme, klasör görselleri, eski önizleme, 3MF.
    images: Vec<String>,
    cover: String,
    has_preview: bool,
    file_count: i64,
    stl_count: i64,
    stl_size: i64,
    status: String,
    status_at: Option<String>,
    notes: String,
    fav: bool,
    ml: Option<f64>,
    h: Option<f64>,
    part_sel: Option<Value>,
    missing: bool,
    added_at: String,
    tags: Vec<String>,
}

fn resolve_cover(root: &Path, covers: &Path, cover: &str, ver: i64) -> Option<String> {
    if let Some(u) = cover.strip_prefix("url:") {
        return Some(u.to_string());
    }
    if let Some(f) = cover.strip_prefix("app:") {
        return Some(format!("{}?v={ver}", covers.join(f).display()));
    }
    cover.strip_prefix("rel:").filter(|r| safe_rel(r)).map(|r| join_rel(root, r).display().to_string())
}

#[tauri::command]
fn list_figures(state: State<AppState>) -> Res<Vec<Figure>> {
    let db = state.db.lock().unwrap();
    let roots: HashMap<i64, PathBuf> = db
        .prepare("SELECT id, path FROM folders")
        .map_err(err)?
        .query_map([], |r| Ok((r.get(0)?, PathBuf::from(r.get::<_, String>(1)?))))
        .map_err(err)?
        .collect::<Result<_, _>>()
        .map_err(err)?;
    let mut st = db
        .prepare(
            "SELECT id, folder_id, uid, rel, name, kategori, seri, is_tag, tek, parca, size, mtime, types, destekli, desteksiz,
                    images, file_count, stl_count, stl_size, mf3, legacy_preview, preview_ver, cover, cover_ver,
                    status, status_at, notes, fav, ml, h, part_sel, missing, added_at,
                    (SELECT group_concat(t.name, char(31)) FROM figure_tags ft JOIN tags t ON t.id=ft.tag_id WHERE ft.figure_id=figures.id)
             FROM figures",
        )
        .map_err(err)?;
    let rows = st
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let folder_id: i64 = r.get(1)?;
            let uid: String = r.get(2)?;
            let root = roots.get(&folder_id).cloned().unwrap_or_default();
            let preview_ver: i64 = r.get(21)?;
            let cover: String = r.get(22)?;
            let mut images = vec![];
            if let Some(c) = resolve_cover(&root, &state.covers, &cover, r.get(23)?) {
                images.push(c);
            }
            if preview_ver > 0 {
                images.push(format!("{}?v={preview_ver}", preview_thumb(&state.thumbs, id).display()));
            }
            let imgs: Vec<String> = serde_json::from_str(&r.get::<_, String>(15)?).unwrap_or_default();
            images.extend(imgs.iter().filter(|x| safe_rel(x)).map(|x| join_rel(&root, x).display().to_string()));
            if r.get::<_, i64>(20)? != 0 {
                images.push(join_rel(&root, &format!("_arsiv/onizleme/{uid}.png")).display().to_string());
            }
            if r.get::<_, i64>(19)? != 0 {
                images.push(mf3_thumb(&state.thumbs, folder_id, &uid).display().to_string());
            }
            let tags: Option<String> = r.get(33)?;
            Ok(Figure {
                id,
                folder_id,
                uid,
                rel: r.get(3)?,
                name: r.get(4)?,
                kategori: r.get(5)?,
                seri: r.get(6)?,
                is_tag: r.get(7)?,
                tek: r.get::<_, i64>(8)? != 0,
                parca: r.get::<_, i64>(9)? != 0,
                size: r.get(10)?,
                mtime: r.get(11)?,
                types: serde_json::from_str(&r.get::<_, String>(12)?).unwrap_or(json!({})),
                destekli: r.get::<_, i64>(13)? != 0,
                desteksiz: r.get::<_, i64>(14)? != 0,
                images,
                cover,
                has_preview: preview_ver > 0,
                file_count: r.get(16)?,
                stl_count: r.get(17)?,
                stl_size: r.get(18)?,
                status: r.get(24)?,
                status_at: r.get(25)?,
                notes: r.get(26)?,
                fav: r.get::<_, i64>(27)? != 0,
                ml: r.get(28)?,
                h: r.get(29)?,
                part_sel: r.get::<_, Option<String>>(30)?.and_then(|s| serde_json::from_str(&s).ok()),
                missing: r.get::<_, i64>(31)? != 0,
                added_at: r.get(32)?,
                tags: tags.map(|s| s.split('\u{1f}').map(String::from).collect()).unwrap_or_default(),
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[derive(Serialize)]
struct FigureDetail {
    path: String,
    files: Vec<(String, u64)>,
    /// Klasördeki görseller (kapak seçimi için), tam yol.
    folder_images: Vec<String>,
}

#[tauri::command]
fn get_figure(state: State<AppState>, id: i64) -> Res<FigureDetail> {
    let db = state.db.lock().unwrap();
    let loc = fig_loc(&db, id)?;
    let (files, images): (String, String) =
        db.query_row("SELECT files, images FROM figures WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
    let images: Vec<String> = serde_json::from_str(&images).unwrap_or_default();
    Ok(FigureDetail {
        path: fig_path(&loc, "")?.display().to_string(),
        files: serde_json::from_str(&files).unwrap_or_default(),
        folder_images: images.iter().filter(|x| safe_rel(x)).map(|x| join_rel(&loc.root, x).display().to_string()).collect(),
    })
}

#[tauri::command]
fn read_file(state: State<AppState>, id: i64, inner: String) -> Res<tauri::ipc::Response> {
    let path = fig_path(&fig_loc(&state.db.lock().unwrap(), id)?, &inner)?;
    Ok(tauri::ipc::Response::new(fs::read(path).map_err(err)?))
}

fn decode_data_url(data_url: &str) -> Res<Vec<u8>> {
    let b64 = data_url.split_once(',').map(|(_, b)| b).unwrap_or(data_url);
    base64::engine::general_purpose::STANDARD.decode(b64).map_err(err)
}

/// Önizleme kaydeder; dönen değer görüntülenecek yol.
#[tauri::command]
fn save_preview(state: State<AppState>, id: i64, data_url: String) -> Res<String> {
    let file = preview_thumb(&state.thumbs, id);
    fs::write(&file, decode_data_url(&data_url)?).map_err(err)?;
    let ver = now_ms();
    state.db.lock().unwrap().execute("UPDATE figures SET preview_ver=? WHERE id=?", params![ver, id]).map_err(err)?;
    Ok(format!("{}?v={ver}", file.display()))
}

#[tauri::command]
fn set_status(state: State<AppState>, ids: Vec<i64>, status: String) -> Res<()> {
    if !STATUSES.contains(&status.as_str()) {
        return Err(format!("bilinmeyen durum: {status}"));
    }
    let mut db = state.db.lock().unwrap();
    let tx = db.transaction().map_err(err)?;
    for id in ids {
        tx.execute("UPDATE figures SET status=?, status_at=datetime('now','localtime') WHERE id=?", params![status, id])
            .map_err(err)?;
        tx.execute("INSERT INTO status_log(figure_id, status) VALUES(?,?)", params![id, status]).map_err(err)?;
    }
    tx.commit().map_err(err)
}

#[derive(Serialize)]
struct LogEntry {
    status: String,
    at: String,
}

#[tauri::command]
fn status_log(state: State<AppState>, id: i64) -> Res<Vec<LogEntry>> {
    let db = state.db.lock().unwrap();
    let mut st = db.prepare("SELECT status, at FROM status_log WHERE figure_id=? ORDER BY id DESC LIMIT 50").map_err(err)?;
    let rows = st.query_map([id], |r| Ok(LogEntry { status: r.get(0)?, at: r.get(1)? })).map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[tauri::command]
fn set_notes(state: State<AppState>, id: i64, notes: String) -> Res<()> {
    state.db.lock().unwrap().execute("UPDATE figures SET notes=? WHERE id=?", params![notes, id]).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn set_fav(state: State<AppState>, ids: Vec<i64>, fav: bool) -> Res<()> {
    let db = state.db.lock().unwrap();
    for id in ids {
        db.execute("UPDATE figures SET fav=? WHERE id=?", params![fav, id]).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
fn add_tag(state: State<AppState>, ids: Vec<i64>, name: String) -> Res<()> {
    let name = name.trim();
    if name.is_empty() {
        return Ok(());
    }
    let mut db = state.db.lock().unwrap();
    let tx = db.transaction().map_err(err)?;
    tx.execute("INSERT OR IGNORE INTO tags(name) VALUES(?)", [name]).map_err(err)?;
    let tag_id: i64 = tx.query_row("SELECT id FROM tags WHERE name=?", [name], |r| r.get(0)).map_err(err)?;
    for id in ids {
        tx.execute("INSERT OR IGNORE INTO figure_tags(figure_id, tag_id) VALUES(?,?)", params![id, tag_id]).map_err(err)?;
    }
    tx.commit().map_err(err)
}

#[tauri::command]
fn remove_tag(state: State<AppState>, id: i64, name: String) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM figure_tags WHERE figure_id=? AND tag_id=(SELECT id FROM tags WHERE name=?)", params![id, name])
        .map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM figure_tags)", []).map_err(err)?;
    Ok(())
}

/// Figürlerin içindeki dosya adlarında arama (en az 3 harf). Büyük/küçük harf duyarsız.
#[tauri::command]
fn search_files(state: State<AppState>, q: String) -> Res<Vec<i64>> {
    let q = q.trim().to_lowercase();
    if q.chars().count() < 3 {
        return Ok(vec![]);
    }
    let db = state.db.lock().unwrap();
    let mut st = db.prepare("SELECT id, files FROM figures WHERE missing=0").map_err(err)?;
    let rows = st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))).map_err(err)?;
    Ok(rows.filter_map(Result::ok).filter(|(_, f)| f.to_lowercase().contains(&q)).map(|(id, _)| id).collect())
}

/// Figürü (klasörü ya da tek dosyayı) Çöp Sepeti'ne / Geri Dönüşüm Kutusu'na taşır ve arşivden çıkarır.
#[tauri::command]
fn delete_figure(state: State<AppState>, id: i64) -> Res<()> {
    let (loc, cover) = {
        let db = state.db.lock().unwrap();
        let cover: String = db.query_row("SELECT cover FROM figures WHERE id=?", [id], |r| r.get(0)).map_err(err)?;
        (fig_loc(&db, id)?, cover)
    };
    if loc.rel.is_empty() || loc.rel.split('/').next() == Some("_arsiv") {
        return Err("Bu kayıt silinemez".into());
    }
    let path = fig_path(&loc, "")?;
    if !path.exists() {
        return Err("Dosya diskte bulunamadı (disk takılı mı?)".into());
    }
    if !probe_writable(&loc.root) {
        state.writable.lock().unwrap().insert(loc.root.display().to_string(), false);
        return Err(READ_ONLY_MSG.into());
    }
    let mut ctx = trash::TrashContext::default();
    #[cfg(target_os = "macos")]
    {
        // Finder yöntemi "Geri koy" sağlar ama Finder'ı yönetme izni ister; bu yöntem izin istemez.
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        ctx.set_delete_method(DeleteMethod::NsFileManager);
    }
    ctx.delete(&path).map_err(|e| format!("Çöp Sepeti'ne taşınamadı: {e}"))?;

    let _ = fs::remove_file(preview_thumb(&state.thumbs, id));
    if let Some(f) = cover.strip_prefix("app:") {
        let _ = fs::remove_file(state.covers.join(f));
    }
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM figures WHERE id=?", [id]).map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM figure_tags)", []).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn forget_missing(state: State<AppState>) -> Res<i64> {
    let n = state.db.lock().unwrap().execute("DELETE FROM figures WHERE missing=1", []).map_err(err)?;
    Ok(n as i64)
}

// ---------- Ölçüm ve baskı hesabı ----------

#[derive(Serialize)]
struct PartMeasure {
    inner: String,
    size: u64,
    #[serde(flatten)]
    m: stl::Measure,
}

#[derive(Serialize, Clone)]
struct MeasureProgress {
    id: i64,
    done: usize,
    total: usize,
}

fn measure_blocking(app: &AppHandle, id: i64, inners: Vec<String>) -> Res<Vec<PartMeasure>> {
    let state = app.state::<AppState>();
    let loc = fig_loc(&state.db.lock().unwrap(), id)?;
    let total = inners.len();
    let mut out = vec![];
    for (i, inner) in inners.into_iter().enumerate() {
        let _ = app.emit("measure-progress", MeasureProgress { id, done: i, total });
        let path = fig_path(&loc, &inner)?;
        let Ok(meta) = fs::metadata(&path) else { continue };
        let size = meta.len();
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0);
        let key = path.display().to_string();
        let cached: Option<String> = state
            .db
            .lock()
            .unwrap()
            .query_row("SELECT data FROM stl_cache WHERE path=? AND size=? AND mtime=?", params![key, size as i64, mtime], |r| r.get(0))
            .optional()
            .map_err(err)?;
        let m = match cached.and_then(|c| serde_json::from_str::<stl::Measure>(&c).ok()) {
            Some(m) => m,
            None => {
                let Ok(m) = stl::measure(&path) else { continue };
                state
                    .db
                    .lock()
                    .unwrap()
                    .execute(
                        "INSERT OR REPLACE INTO stl_cache(path, size, mtime, data) VALUES(?,?,?,?)",
                        params![key, size as i64, mtime, serde_json::to_string(&m).unwrap()],
                    )
                    .map_err(err)?;
                m
            }
        };
        out.push(PartMeasure { inner, size, m });
    }
    let _ = app.emit("measure-progress", MeasureProgress { id, done: total, total });
    Ok(out)
}

#[tauri::command]
async fn measure(app: AppHandle, id: i64, inners: Vec<String>) -> Res<Vec<PartMeasure>> {
    tauri::async_runtime::spawn_blocking(move || measure_blocking(&app, id, inners)).await.map_err(err)?
}

#[tauri::command]
fn set_olcu(state: State<AppState>, id: i64, ml: Option<f64>, h: Option<f64>) -> Res<()> {
    state.db.lock().unwrap().execute("UPDATE figures SET ml=?, h=? WHERE id=?", params![ml, h, id]).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn set_part_sel(state: State<AppState>, id: i64, sel: Option<Vec<String>>) -> Res<()> {
    let v = sel.map(|s| serde_json::to_string(&s).unwrap());
    state.db.lock().unwrap().execute("UPDATE figures SET part_sel=? WHERE id=?", params![v, id]).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn get_setting(state: State<AppState>, key: String) -> Res<Option<Value>> {
    let v: Option<String> = state
        .db
        .lock()
        .unwrap()
        .query_row("SELECT value FROM settings WHERE key=?", [key], |r| r.get(0))
        .optional()
        .map_err(err)?;
    Ok(v.and_then(|s| serde_json::from_str(&s).ok()))
}

#[tauri::command]
fn set_setting(state: State<AppState>, key: String, value: Value) -> Res<()> {
    state
        .db
        .lock()
        .unwrap()
        .execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?,?)", params![key, value.to_string()])
        .map_err(err)?;
    Ok(())
}

// ---------- Kapak ----------

/// `value`: "" otomatik, ya da arşiv klasöründeki bir görselin tam yolu.
#[tauri::command]
fn set_cover(state: State<AppState>, id: i64, value: String) -> Res<()> {
    let db = state.db.lock().unwrap();
    let cover = if value.is_empty() {
        String::new()
    } else {
        let loc = fig_loc(&db, id)?;
        let rel = Path::new(&value)
            .strip_prefix(&loc.root)
            .map_err(|_| "görsel arşiv klasöründe değil".to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        format!("rel:{rel}")
    };
    db.execute("UPDATE figures SET cover=?, cover_ver=? WHERE id=?", params![cover, now_ms(), id]).map_err(err)?;
    Ok(())
}

fn store_cover(state: &AppState, id: i64, bytes: &[u8], ext: &str) -> Res<()> {
    let db = state.db.lock().unwrap();
    let old: String = db.query_row("SELECT cover FROM figures WHERE id=?", [id], |r| r.get(0)).map_err(err)?;
    if let Some(f) = old.strip_prefix("app:") {
        let _ = fs::remove_file(state.covers.join(f));
    }
    let name = format!("{id}_{}.{ext}", now_ms());
    fs::write(state.covers.join(&name), bytes).map_err(err)?;
    db.execute("UPDATE figures SET cover=?, cover_ver=? WHERE id=?", params![format!("app:{name}"), now_ms(), id]).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn save_cover_data(state: State<AppState>, id: i64, data_url: String) -> Res<()> {
    let bytes = decode_data_url(&data_url)?;
    let ext = web::image_ext(&bytes).ok_or("desteklenmeyen görsel türü")?;
    store_cover(&state, id, &bytes, ext)
}

#[tauri::command]
async fn search_images(q: String) -> Res<web::SearchResult> {
    tauri::async_runtime::spawn_blocking(move || web::search(&q)).await.map_err(err)?
}

/// İnternetteki görseli indirip kapak yapar. Dönen değer: yalnızca küçük resim indirilebildiyse true.
#[tauri::command]
async fn download_cover(app: AppHandle, id: i64, full: String, thumb: String, page: String) -> Res<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, ext, low) = web::download(&full, &thumb, &page)?;
        store_cover(&app.state::<AppState>(), id, &bytes, ext)?;
        Ok(low)
    })
    .await
    .map_err(err)?
}

// ---------- Gelen kutusu ----------

#[derive(Serialize)]
struct InboxList {
    dir: String,
    items: Vec<inbox::Item>,
    ignored: usize,
}

fn ignore_list(db: &Connection) -> Vec<String> {
    db.query_row("SELECT value FROM settings WHERE key='inbox_ignore'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[tauri::command]
async fn inbox_list(app: AppHandle) -> Res<InboxList> {
    let dir = app.path().download_dir().map_err(err)?;
    let ignored = ignore_list(&app.state::<AppState>().db.lock().unwrap());
    let d = dir.clone();
    let items = tauri::async_runtime::spawn_blocking(move || inbox::list(&d)).await.map_err(err)??;
    let (items, skipped): (Vec<_>, Vec<_>) = items.into_iter().partition(|i| !ignored.contains(&format!("{}|{}", i.name, i.size)));
    Ok(InboxList { dir: dir.display().to_string(), items, ignored: skipped.len() })
}

#[tauri::command]
async fn inbox_place(app: AppHandle, name: String, folder_id: i64, target: String, extract: bool) -> Res<inbox::Placed> {
    let dir = app.path().download_dir().map_err(err)?;
    let root = folder_root(&app.state::<AppState>().db.lock().unwrap(), folder_id)?;
    if !probe_writable(&root) {
        return Err(READ_ONLY_MSG.into());
    }
    tauri::async_runtime::spawn_blocking(move || inbox::place(&dir, &name, &root, &target, extract)).await.map_err(err)?
}

/// `key` ("ad|boyut") yoksayılanlara eklenir; boşsa liste temizlenir (hepsini geri getir).
#[tauri::command]
fn inbox_ignore(state: State<AppState>, key: Option<String>) -> Res<()> {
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

// ---------- Dosya işlemleri ----------

#[tauri::command]
fn open_file(app: AppHandle, state: State<AppState>, id: i64, inner: String) -> Res<()> {
    let path = fig_path(&fig_loc(&state.db.lock().unwrap(), id)?, &inner)?;
    app.opener().open_path(path.display().to_string(), None::<&str>).map_err(err)
}

/// Dosyayı Finder/Gezgin'de gösterir; `inner` boşsa figür klasörünü açar.
#[tauri::command]
fn reveal_file(app: AppHandle, state: State<AppState>, id: i64, inner: String) -> Res<()> {
    let loc = fig_loc(&state.db.lock().unwrap(), id)?;
    let path = fig_path(&loc, &inner)?;
    if inner.is_empty() && !loc.tek {
        return app.opener().open_path(path.display().to_string(), None::<&str>).map_err(err);
    }
    app.opener().reveal_item_in_dir(path).map_err(err)
}

/// Kullanıcının kaydet penceresinde seçtiği yere metin yazar (CSV dışa aktarma).
#[tauri::command]
fn write_text(path: String, content: String) -> Res<()> {
    fs::write(path, content).map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let thumbs = dir.join("thumbs");
            let covers = dir.join("covers");
            fs::create_dir_all(&thumbs)?;
            fs::create_dir_all(&covers)?;
            let db = Connection::open(dir.join("arsiv.db"))?;
            migrate(&db)?;
            let roots: Vec<String> =
                db.prepare("SELECT path FROM folders")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
            for r in roots {
                let _ = app.asset_protocol_scope().allow_directory(&r, true);
            }
            app.manage(AppState { db: Mutex::new(db), thumbs, covers, writable: Mutex::new(HashMap::new()) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_folders,
            add_folder,
            remove_folder,
            scan_all,
            list_figures,
            get_figure,
            read_file,
            save_preview,
            set_status,
            status_log,
            set_notes,
            set_fav,
            add_tag,
            remove_tag,
            forget_missing,
            delete_figure,
            search_files,
            measure,
            set_olcu,
            set_part_sel,
            get_setting,
            set_setting,
            set_cover,
            save_cover_data,
            search_images,
            download_cover,
            inbox_list,
            inbox_place,
            inbox_ignore,
            open_file,
            reveal_file,
            write_text
        ])
        .run(tauri::generate_context!())
        .expect("uygulama başlatılamadı");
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
        let mut ctx = trash::TrashContext::default();
        #[cfg(target_os = "macos")]
        {
            use trash::macos::{DeleteMethod, TrashContextExtMacos};
            ctx.set_delete_method(DeleteMethod::NsFileManager);
        }
        ctx.delete(&d).unwrap();
        assert!(!d.exists());
        println!("Çöp Sepeti'ne taşındı");
    }
}
