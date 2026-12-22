//! Dosya okuma, açma ve Finder/Gezgin'de gösterme.
use crate::{paths::*, state::*};
use std::fs;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub fn read_file(state: State<AppState>, id: i64, inner: String) -> Res<tauri::ipc::Response> {
    let path = fig_path(&fig_loc(&state.db.lock().unwrap(), id)?, &inner)?;
    Ok(tauri::ipc::Response::new(fs::read(path).map_err(err)?))
}

#[tauri::command]
pub fn open_file(app: AppHandle, state: State<AppState>, id: i64, inner: String) -> Res<()> {
    let path = fig_path(&fig_loc(&state.db.lock().unwrap(), id)?, &inner)?;
    app.opener().open_path(path.display().to_string(), None::<&str>).map_err(err)
}

/// Dosyayı Finder/Gezgin'de gösterir; `inner` boşsa figür klasörünü açar.
#[tauri::command]
pub fn reveal_file(app: AppHandle, state: State<AppState>, id: i64, inner: String) -> Res<()> {
    let loc = fig_loc(&state.db.lock().unwrap(), id)?;
    let path = fig_path(&loc, &inner)?;
    if inner.is_empty() && !loc.tek {
        return app.opener().open_path(path.display().to_string(), None::<&str>).map_err(err);
    }
    app.opener().reveal_item_in_dir(path).map_err(err)
}

/// Kullanıcının kaydet penceresinde seçtiği yere metin yazar (CSV dışa aktarma).
#[tauri::command]
pub fn write_text(path: String, content: String) -> Res<()> {
    fs::write(path, content).map_err(err)
}
