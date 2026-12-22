//! STL ölçümü (önbellekli) ve figürün ölçü/parça seçimi.
use crate::{paths::*, state::*, stl};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::{fs, time::UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Serialize)]
pub struct PartMeasure {
    pub inner: String,
    pub size: u64,
    #[serde(flatten)]
    pub m: stl::Measure,
}

#[derive(Serialize, Clone)]
pub struct MeasureProgress {
    pub id: i64,
    pub done: usize,
    pub total: usize,
}

pub fn measure_blocking(app: &AppHandle, id: i64, inners: Vec<String>) -> Res<Vec<PartMeasure>> {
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
pub async fn measure(app: AppHandle, id: i64, inners: Vec<String>) -> Res<Vec<PartMeasure>> {
    tauri::async_runtime::spawn_blocking(move || measure_blocking(&app, id, inners)).await.map_err(err)?
}

#[tauri::command]
pub fn set_olcu(state: State<AppState>, id: i64, ml: Option<f64>, h: Option<f64>) -> Res<()> {
    state.db.lock().unwrap().execute("UPDATE figures SET ml=?, h=? WHERE id=?", params![ml, h, id]).map_err(err)?;
    Ok(())
}

#[tauri::command]
pub fn set_part_sel(state: State<AppState>, id: i64, sel: Option<Vec<String>>) -> Res<()> {
    let v = sel.map(|s| serde_json::to_string(&s).unwrap());
    state.db.lock().unwrap().execute("UPDATE figures SET part_sel=? WHERE id=?", params![v, id]).map_err(err)?;
    Ok(())
}
