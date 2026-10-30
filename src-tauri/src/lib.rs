mod stl;

use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use walkdir::WalkDir;

const STATUSES: &[&str] = &["yeni", "basilacak", "basiliyor", "basildi", "boyandi", "satildi"];

struct AppState {
    db: Mutex<Connection>,
    thumbs: PathBuf,
}

type Res<T> = Result<T, String>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS folders(
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS models(
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  folder_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  triangles INTEGER NOT NULL DEFAULT 0,
  dx REAL NOT NULL DEFAULT 0,
  dy REAL NOT NULL DEFAULT 0,
  dz REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'yeni',
  status_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  missing INTEGER NOT NULL DEFAULT 0,
  thumb_ver INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tags(
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS model_tags(
  model_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY(model_id, tag_id)
);
CREATE TABLE IF NOT EXISTS status_log(
  id INTEGER PRIMARY KEY,
  model_id INTEGER NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
";

#[derive(Serialize)]
struct Folder {
    id: i64,
    path: String,
    count: i64,
}

#[derive(Serialize)]
struct Model {
    id: i64,
    path: String,
    name: String,
    folder_id: Option<i64>,
    size: i64,
    mtime: i64,
    triangles: i64,
    dx: f64,
    dy: f64,
    dz: f64,
    status: String,
    status_at: Option<String>,
    notes: String,
    added_at: String,
    missing: bool,
    thumb: Option<String>,
    thumb_ver: i64,
    tags: Vec<String>,
}

#[derive(Serialize)]
struct Thumb {
    path: String,
    ver: i64,
}

#[derive(Serialize)]
struct LogEntry {
    status: String,
    at: String,
}

#[derive(Serialize, Default)]
struct ScanSummary {
    added: i64,
    updated: i64,
    moved: i64,
    missing: i64,
    total: i64,
}

#[derive(Serialize, Clone)]
struct ScanProgress {
    done: usize,
    total: usize,
    folder: String,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn model_path(db: &Connection, id: i64) -> Res<String> {
    db.query_row("SELECT path FROM models WHERE id=?", [id], |r| r.get(0)).map_err(err)
}

// ---------- Klasörler ----------

#[tauri::command]
fn list_folders(state: State<AppState>) -> Res<Vec<Folder>> {
    let db = state.db.lock().unwrap();
    let mut st = db
        .prepare("SELECT f.id, f.path, (SELECT COUNT(*) FROM models m WHERE m.folder_id=f.id) FROM folders f ORDER BY f.path")
        .map_err(err)?;
    let rows = st
        .query_map([], |r| Ok(Folder { id: r.get(0)?, path: r.get(1)?, count: r.get(2)? }))
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[tauri::command]
fn add_folder(state: State<AppState>, path: String) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute("INSERT OR IGNORE INTO folders(path) VALUES(?)", [path]).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn remove_folder(state: State<AppState>, id: i64) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM folders WHERE id=?", [id]).map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM model_tags)", []).map_err(err)?;
    Ok(())
}

// ---------- Tarama ----------

fn is_stl(p: &Path) -> bool {
    p.extension().map(|e| e.eq_ignore_ascii_case("stl")).unwrap_or(false)
}

fn scan_blocking(app: &AppHandle) -> Res<ScanSummary> {
    let state = app.state::<AppState>();
    let mut sum = ScanSummary::default();

    let folders: Vec<(i64, String)> = {
        let db = state.db.lock().unwrap();
        let mut st = db.prepare("SELECT id, path FROM folders").map_err(err)?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
        rows.collect::<Result<_, _>>().map_err(err)?
    };

    // 1) Diskte artık olmayan dosyaları "kayıp" olarak işaretle (taşınmış dosyaları yakalamak için önce).
    {
        let db = state.db.lock().unwrap();
        let mut st = db.prepare("SELECT id, path FROM models WHERE missing=0").map_err(err)?;
        let gone: Vec<i64> = st
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(err)?
            .filter_map(Result::ok)
            .filter(|(_, p)| !Path::new(p).exists())
            .map(|(id, _)| id)
            .collect();
        for id in gone {
            db.execute("UPDATE models SET missing=1 WHERE id=?", [id]).map_err(err)?;
        }
    }

    // 2) Klasörleri gez.
    for (folder_id, root) in folders {
        let files: Vec<PathBuf> = WalkDir::new(&root)
            .follow_links(true)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_file() && is_stl(e.path()))
            .map(|e| e.into_path())
            .collect();
        let total = files.len();

        for (i, p) in files.iter().enumerate() {
            if i % 10 == 0 {
                let _ = app.emit("scan-progress", ScanProgress { done: i, total, folder: root.clone() });
            }
            let Ok(meta) = fs::metadata(p) else { continue };
            let size = meta.len() as i64;
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let path_s = p.to_string_lossy().to_string();
            let name = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();

            let existing: Option<(i64, i64, i64)> = {
                let db = state.db.lock().unwrap();
                db.query_row("SELECT id, size, mtime FROM models WHERE path=?", [&path_s], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .optional()
                .map_err(err)?
            };

            match existing {
                Some((id, s, m)) if s == size && m == mtime => {
                    let db = state.db.lock().unwrap();
                    db.execute("UPDATE models SET missing=0, folder_id=? WHERE id=?", params![folder_id, id])
                        .map_err(err)?;
                }
                Some((id, _, _)) => {
                    let Ok(st) = stl::analyze(p) else { continue };
                    let db = state.db.lock().unwrap();
                    db.execute(
                        "UPDATE models SET size=?, mtime=?, triangles=?, dx=?, dy=?, dz=?, missing=0, thumb_ver=0, folder_id=? WHERE id=?",
                        params![size, mtime, st.triangles, st.dx, st.dy, st.dz, folder_id, id],
                    )
                    .map_err(err)?;
                    sum.updated += 1;
                }
                None => {
                    // Aynı ad + boyutta kayıp bir kayıt varsa dosya taşınmış demektir: bilgileri koru.
                    let moved: Option<i64> = {
                        let db = state.db.lock().unwrap();
                        db.query_row(
                            "SELECT id FROM models WHERE missing=1 AND name=? AND size=? LIMIT 1",
                            params![name, size],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(err)?
                    };
                    if let Some(id) = moved {
                        let db = state.db.lock().unwrap();
                        db.execute(
                            "UPDATE models SET path=?, folder_id=?, mtime=?, missing=0 WHERE id=?",
                            params![path_s, folder_id, mtime, id],
                        )
                        .map_err(err)?;
                        sum.moved += 1;
                    } else {
                        let Ok(st) = stl::analyze(p) else { continue };
                        let db = state.db.lock().unwrap();
                        db.execute(
                            "INSERT INTO models(path, name, folder_id, size, mtime, triangles, dx, dy, dz) VALUES(?,?,?,?,?,?,?,?,?)",
                            params![path_s, name, folder_id, size, mtime, st.triangles, st.dx, st.dy, st.dz],
                        )
                        .map_err(err)?;
                        sum.added += 1;
                    }
                }
            }
        }
        let _ = app.emit("scan-progress", ScanProgress { done: total, total, folder: root.clone() });
    }

    let db = state.db.lock().unwrap();
    sum.missing = db.query_row("SELECT COUNT(*) FROM models WHERE missing=1", [], |r| r.get(0)).map_err(err)?;
    sum.total = db.query_row("SELECT COUNT(*) FROM models", [], |r| r.get(0)).map_err(err)?;
    Ok(sum)
}

#[tauri::command]
async fn scan_all(app: AppHandle) -> Res<ScanSummary> {
    tauri::async_runtime::spawn_blocking(move || scan_blocking(&app)).await.map_err(err)?
}

// ---------- Modeller ----------

#[tauri::command]
fn list_models(state: State<AppState>) -> Res<Vec<Model>> {
    let db = state.db.lock().unwrap();
    let mut st = db
        .prepare(
            "SELECT m.id, m.path, m.name, m.folder_id, m.size, m.mtime, m.triangles, m.dx, m.dy, m.dz,
                    m.status, m.status_at, m.notes, m.added_at, m.missing, m.thumb_ver,
                    (SELECT group_concat(t.name, char(31)) FROM model_tags mt JOIN tags t ON t.id=mt.tag_id WHERE mt.model_id=m.id)
             FROM models m",
        )
        .map_err(err)?;
    let thumbs = state.thumbs.clone();
    let rows = st
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let thumb_ver: i64 = r.get(15)?;
            let tags: Option<String> = r.get(16)?;
            Ok(Model {
                id,
                path: r.get(1)?,
                name: r.get(2)?,
                folder_id: r.get(3)?,
                size: r.get(4)?,
                mtime: r.get(5)?,
                triangles: r.get(6)?,
                dx: r.get(7)?,
                dy: r.get(8)?,
                dz: r.get(9)?,
                status: r.get(10)?,
                status_at: r.get(11)?,
                notes: r.get(12)?,
                added_at: r.get(13)?,
                missing: r.get::<_, i64>(14)? != 0,
                thumb: (thumb_ver > 0).then(|| thumbs.join(format!("{id}.png")).to_string_lossy().to_string()),
                thumb_ver,
                tags: tags
                    .map(|s| s.split('\u{1f}').map(String::from).collect())
                    .unwrap_or_default(),
            })
        })
        .map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[tauri::command]
fn read_stl(state: State<AppState>, id: i64) -> Res<tauri::ipc::Response> {
    let path = model_path(&state.db.lock().unwrap(), id)?;
    let bytes = fs::read(path).map_err(err)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn save_thumbnail(state: State<AppState>, id: i64, data_url: String) -> Res<Thumb> {
    let b64 = data_url.split_once(',').map(|(_, b)| b).unwrap_or(&data_url);
    let png = base64::engine::general_purpose::STANDARD.decode(b64).map_err(err)?;
    let file = state.thumbs.join(format!("{id}.png"));
    fs::write(&file, png).map_err(err)?;
    let ver = now_ms();
    let db = state.db.lock().unwrap();
    db.execute("UPDATE models SET thumb_ver=? WHERE id=?", params![ver, id]).map_err(err)?;
    Ok(Thumb { path: file.to_string_lossy().to_string(), ver })
}

#[tauri::command]
fn set_status(state: State<AppState>, ids: Vec<i64>, status: String) -> Res<()> {
    if !STATUSES.contains(&status.as_str()) {
        return Err(format!("bilinmeyen durum: {status}"));
    }
    let mut db = state.db.lock().unwrap();
    let tx = db.transaction().map_err(err)?;
    for id in ids {
        tx.execute(
            "UPDATE models SET status=?, status_at=datetime('now','localtime') WHERE id=?",
            params![status, id],
        )
        .map_err(err)?;
        tx.execute("INSERT INTO status_log(model_id, status) VALUES(?,?)", params![id, status]).map_err(err)?;
    }
    tx.commit().map_err(err)
}

#[tauri::command]
fn status_log(state: State<AppState>, id: i64) -> Res<Vec<LogEntry>> {
    let db = state.db.lock().unwrap();
    let mut st = db
        .prepare("SELECT status, at FROM status_log WHERE model_id=? ORDER BY id DESC LIMIT 50")
        .map_err(err)?;
    let rows = st.query_map([id], |r| Ok(LogEntry { status: r.get(0)?, at: r.get(1)? })).map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[tauri::command]
fn set_notes(state: State<AppState>, id: i64, notes: String) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute("UPDATE models SET notes=? WHERE id=?", params![notes, id]).map_err(err)?;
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
        tx.execute("INSERT OR IGNORE INTO model_tags(model_id, tag_id) VALUES(?,?)", params![id, tag_id])
            .map_err(err)?;
    }
    tx.commit().map_err(err)
}

#[tauri::command]
fn remove_tag(state: State<AppState>, id: i64, name: String) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute(
        "DELETE FROM model_tags WHERE model_id=? AND tag_id=(SELECT id FROM tags WHERE name=?)",
        params![id, name],
    )
    .map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM model_tags)", []).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn forget_missing(state: State<AppState>) -> Res<i64> {
    let db = state.db.lock().unwrap();
    let n = db.execute("DELETE FROM models WHERE missing=1", []).map_err(err)?;
    Ok(n as i64)
}

#[tauri::command]
fn open_file(app: AppHandle, state: State<AppState>, id: i64) -> Res<()> {
    let path = model_path(&state.db.lock().unwrap(), id)?;
    app.opener().open_path(path, None::<&str>).map_err(err)
}

#[tauri::command]
fn reveal_file(app: AppHandle, state: State<AppState>, id: i64) -> Res<()> {
    let path = model_path(&state.db.lock().unwrap(), id)?;
    app.opener().reveal_item_in_dir(path).map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let thumbs = dir.join("thumbs");
            fs::create_dir_all(&thumbs)?;
            let db = Connection::open(dir.join("arsiv.db"))?;
            db.execute_batch(SCHEMA)?;
            app.manage(AppState { db: Mutex::new(db), thumbs });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_folders,
            add_folder,
            remove_folder,
            scan_all,
            list_models,
            read_stl,
            save_thumbnail,
            set_status,
            status_log,
            set_notes,
            add_tag,
            remove_tag,
            forget_missing,
            open_file,
            reveal_file
        ])
        .run(tauri::generate_context!())
        .expect("uygulama başlatılamadı");
}
