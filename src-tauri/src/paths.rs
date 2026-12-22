//! Göreli yollardan güvenli tam yollar.
use crate::state::{err, Res};
use rusqlite::Connection;
use std::path::{Component, Path, PathBuf};

pub fn join_rel(root: &Path, rel: &str) -> PathBuf {
    let mut p = root.to_path_buf();
    for part in rel.split('/').filter(|s| !s.is_empty()) {
        p.push(part);
    }
    p
}

pub fn safe_rel(rel: &str) -> bool {
    Path::new(rel).components().all(|c| matches!(c, Component::Normal(_)))
}

pub fn folder_root(db: &Connection, folder_id: i64) -> Res<PathBuf> {
    db.query_row("SELECT path FROM folders WHERE id=?", [folder_id], |r| r.get::<_, String>(0))
        .map(PathBuf::from)
        .map_err(err)
}

pub struct FigLoc {
    pub root: PathBuf,
    pub rel: String,
    pub tek: bool,
}

pub fn fig_loc(db: &Connection, id: i64) -> Res<FigLoc> {
    db.query_row(
        "SELECT f.path, g.rel, g.tek FROM figures g JOIN folders f ON f.id=g.folder_id WHERE g.id=?",
        [id],
        |r| Ok(FigLoc { root: PathBuf::from(r.get::<_, String>(0)?), rel: r.get(1)?, tek: r.get::<_, i64>(2)? != 0 }),
    )
    .map_err(err)
}

/// Figürün içindeki bir dosyanın tam yolu. `inner` boşsa figürün kendisi (tek dosya ya da klasör).
pub fn fig_path(loc: &FigLoc, inner: &str) -> Res<PathBuf> {
    if !safe_rel(&loc.rel) || (!inner.is_empty() && !safe_rel(inner)) {
        return Err("geçersiz yol".into());
    }
    let base = join_rel(&loc.root, &loc.rel);
    Ok(if loc.tek || inner.is_empty() { base } else { join_rel(&base, inner) })
}

pub fn mf3_thumb(thumbs: &Path, folder_id: i64, uid: &str) -> PathBuf {
    thumbs.join(format!("3mf_{folder_id}_{uid}.png"))
}

pub fn preview_thumb(thumbs: &Path, id: i64) -> PathBuf {
    thumbs.join(format!("{id}.png"))
}
