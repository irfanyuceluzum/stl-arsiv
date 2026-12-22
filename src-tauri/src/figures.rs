//! Figür kayıtları: listeleme, durum, not, etiket, arama, silme.
use crate::{paths::*, state::*, thumbs::thumb_path};
use rusqlite::params;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::{Path, PathBuf}};
use tauri::State;

pub const STATUSES: &[&str] = &["yeni", "basilacak", "basiliyor", "basildi", "boyandi", "satista", "satildi"];

#[derive(Serialize)]
pub struct Figure {
    pub id: i64,
    pub folder_id: i64,
    pub uid: String,
    pub rel: String,
    pub name: String,
    pub kategori: String,
    pub seri: String,
    pub is_tag: String,
    pub tek: bool,
    pub parca: bool,
    pub size: i64,
    pub mtime: i64,
    pub types: Value,
    pub destekli: bool,
    pub desteksiz: bool,
    /// Görüntülenecek adaylar sırasıyla (tam yol ya da http adresi): kapak, önizleme, klasör görselleri, eski önizleme, 3MF.
    pub images: Vec<String>,
    /// Uygulama klasöründeki küçük kopya; arşiv diski takılı olmasa da görünür.
    pub thumb: Option<String>,
    pub cover: String,
    pub has_preview: bool,
    pub file_count: i64,
    pub stl_count: i64,
    pub stl_size: i64,
    pub status: String,
    pub status_at: Option<String>,
    pub notes: String,
    pub fav: bool,
    pub ml: Option<f64>,
    pub h: Option<f64>,
    pub part_sel: Option<Value>,
    pub missing: bool,
    pub added_at: String,
    pub tags: Vec<String>,
}

pub fn resolve_cover(root: &Path, covers: &Path, cover: &str, ver: i64) -> Option<String> {
    if let Some(u) = cover.strip_prefix("url:") {
        return Some(u.to_string());
    }
    if let Some(f) = cover.strip_prefix("app:") {
        return Some(format!("{}?v={ver}", covers.join(f).display()));
    }
    cover.strip_prefix("rel:").filter(|r| safe_rel(r)).map(|r| join_rel(root, r).display().to_string())
}

#[tauri::command]
pub fn list_figures(state: State<AppState>) -> Res<Vec<Figure>> {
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
                    status, status_at, notes, fav, ml, h, part_sel, missing, added_at, thumb,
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
            let tags: Option<String> = r.get(34)?;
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
                thumb: thumb_path(&state.thumbs, &r.get::<_, String>(33)?),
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
pub struct FigureDetail {
    pub path: String,
    pub files: Vec<(String, u64)>,
    /// Klasördeki görseller (kapak seçimi için), tam yol.
    pub folder_images: Vec<String>,
}

#[tauri::command]
pub fn get_figure(state: State<AppState>, id: i64) -> Res<FigureDetail> {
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
pub fn set_status(state: State<AppState>, ids: Vec<i64>, status: String) -> Res<()> {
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
pub struct LogEntry {
    pub status: String,
    pub at: String,
}

#[tauri::command]
pub fn status_log(state: State<AppState>, id: i64) -> Res<Vec<LogEntry>> {
    let db = state.db.lock().unwrap();
    let mut st = db.prepare("SELECT status, at FROM status_log WHERE figure_id=? ORDER BY id DESC LIMIT 50").map_err(err)?;
    let rows = st.query_map([id], |r| Ok(LogEntry { status: r.get(0)?, at: r.get(1)? })).map_err(err)?;
    rows.collect::<Result<_, _>>().map_err(err)
}

#[tauri::command]
pub fn set_notes(state: State<AppState>, id: i64, notes: String) -> Res<()> {
    state.db.lock().unwrap().execute("UPDATE figures SET notes=? WHERE id=?", params![notes, id]).map_err(err)?;
    Ok(())
}

#[tauri::command]
pub fn set_fav(state: State<AppState>, ids: Vec<i64>, fav: bool) -> Res<()> {
    let db = state.db.lock().unwrap();
    for id in ids {
        db.execute("UPDATE figures SET fav=? WHERE id=?", params![fav, id]).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub fn add_tag(state: State<AppState>, ids: Vec<i64>, name: String) -> Res<()> {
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
pub fn remove_tag(state: State<AppState>, id: i64, name: String) -> Res<()> {
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM figure_tags WHERE figure_id=? AND tag_id=(SELECT id FROM tags WHERE name=?)", params![id, name])
        .map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM figure_tags)", []).map_err(err)?;
    Ok(())
}

/// Figürlerin içindeki dosya adlarında arama (en az 3 harf). Büyük/küçük harf duyarsız.
#[tauri::command]
pub fn search_files(state: State<AppState>, q: String) -> Res<Vec<i64>> {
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
pub fn delete_figure(state: State<AppState>, id: i64) -> Res<()> {
    let (loc, cover, thumb) = {
        let db = state.db.lock().unwrap();
        let (cover, thumb): (String, String) =
            db.query_row("SELECT cover, thumb FROM figures WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?))).map_err(err)?;
        (fig_loc(&db, id)?, cover, thumb)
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
    to_trash(&path)?;

    let _ = fs::remove_file(preview_thumb(&state.thumbs, id));
    if let Some(f) = thumb.split("?v=").next().filter(|f| !f.is_empty()) {
        let _ = fs::remove_file(state.thumbs.join(f));
    }
    if let Some(f) = cover.strip_prefix("app:") {
        let _ = fs::remove_file(state.covers.join(f));
    }
    let db = state.db.lock().unwrap();
    db.execute("DELETE FROM figures WHERE id=?", [id]).map_err(err)?;
    db.execute("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM figure_tags)", []).map_err(err)?;
    Ok(())
}

#[tauri::command]
pub fn forget_missing(state: State<AppState>) -> Res<i64> {
    let n = state.db.lock().unwrap().execute("DELETE FROM figures WHERE missing=1", []).map_err(err)?;
    Ok(n as i64)
}
