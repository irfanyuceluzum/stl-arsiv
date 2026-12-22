//! Arşiv klasörleri ve tarama: diskteki figürleri veritabanıyla eşitler.
use crate::{catalog, legacy::import_legacy, paths::*, state::*};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{fs, path::{Path, PathBuf}, time::Instant};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Serialize)]
pub struct Folder {
    pub id: i64,
    pub path: String,
    pub count: i64,
    pub reachable: bool,
    pub writable: bool,
}

#[tauri::command]
pub fn list_folders(state: State<AppState>) -> Res<Vec<Folder>> {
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
pub fn add_folder(app: AppHandle, state: State<AppState>, path: String) -> Res<()> {
    let _ = app.asset_protocol_scope().allow_directory(&path, true);
    let db = state.db.lock().unwrap();
    db.execute("INSERT OR IGNORE INTO folders(path) VALUES(?)", [path]).map_err(err)?;
    Ok(())
}

#[tauri::command]
pub fn remove_folder(state: State<AppState>, id: i64) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM folders WHERE id=?", [id]).map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM figure_tags)", []).map_err(err)?;
    Ok(())
}

/// Klasörün yeni yerini kaydeder (disk başka harfle/adla bağlandı ya da başka bilgisayara geçildi).
/// Kayıtlar korunur; yeni yerde arşivden hiçbir figür yoksa reddedilir.
#[tauri::command]
pub fn relocate_folder(app: AppHandle, state: State<AppState>, id: i64, path: String) -> Res<()> {
    let db = state.db.lock().unwrap();
    let rels: Vec<String> = db
        .prepare("SELECT rel FROM figures WHERE folder_id=? AND missing=0")
        .map_err(err)?
        .query_map([id], |r| r.get(0))
        .map_err(err)?
        .collect::<Result<_, _>>()
        .map_err(err)?;
    if !rels.is_empty() && !rels.iter().any(|r| join_rel(Path::new(&path), r).exists()) {
        return Err("Seçilen klasörde bu arşivin figürleri yok. Raf klasörlerinin (DC, Marvel…) bulunduğu klasörü seç.".into());
    }
    db.execute("UPDATE folders SET path=? WHERE id=?", params![path, id]).map_err(|_| "Bu klasör arşivde zaten var".to_string())?;
    let _ = app.asset_protocol_scope().allow_directory(&path, true);
    Ok(())
}

#[derive(Serialize, Default)]
pub struct ScanSummary {
    pub added: i64,
    pub moved: i64,
    pub missing: i64,
    pub total: i64,
    pub imported: i64,
    pub unreachable: Vec<String>,
}

#[derive(Serialize, Clone)]
pub struct ScanProgress {
    pub folder: String,
    pub found: usize,
    pub current: String,
}

pub fn read_skip_list(root: &Path) -> Vec<String> {
    fs::read_to_string(root.join("_arsiv").join("atla.txt"))
        .unwrap_or_default()
        .lines()
        .map(|l| l.trim().trim_start_matches('\u{feff}').trim())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(String::from)
        .collect()
}

pub fn upsert(db: &Connection, folder_id: i64, scan_gen: i64, e: &catalog::Entry, mf3: bool, legacy: bool) -> rusqlite::Result<bool> {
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

pub fn has_user_data(db: &Connection, id: i64) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT status<>'yeni' OR notes<>'' OR fav=1 OR cover<>'' OR ml IS NOT NULL OR part_sel IS NOT NULL
                OR EXISTS(SELECT 1 FROM figure_tags WHERE figure_id=figures.id)
         FROM figures WHERE id=?",
        [id],
        |r| r.get(0),
    )
}

/// Kullanıcı verisini bir figürden ötekine taşır ve eskisini siler (klasör taşınınca/yeniden adlandırılınca).
pub fn transfer(db: &Connection, old: i64, new: i64, old_rel: &str, new_rel: &str) -> rusqlite::Result<()> {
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
    db.execute("UPDATE sales SET figure_id=? WHERE figure_id=?", params![new, old])?;
    db.execute("DELETE FROM figures WHERE id=?", [old])?;
    Ok(())
}

/// Bu taramada kaybolan, kullanıcı verisi olan figürleri; aynı adla yeni eklenen tek bir figüre aktarır.
pub fn migrate_orphans(db: &Connection, folder_id: i64, scan_gen: i64) -> rusqlite::Result<i64> {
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

pub fn scan_blocking(app: &AppHandle) -> Res<ScanSummary> {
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
pub async fn scan_all(app: AppHandle) -> Res<ScanSummary> {
    tauri::async_runtime::spawn_blocking(move || scan_blocking(&app)).await.map_err(err)?
}
