//! Kapaklar ve önizlemeler.
use crate::{paths::*, state::*, web};
use base64::Engine;
use rusqlite::params;
use std::{fs, path::Path};
use tauri::{AppHandle, Manager, State};

pub fn decode_data_url(data_url: &str) -> Res<Vec<u8>> {
    let b64 = data_url.split_once(',').map(|(_, b)| b).unwrap_or(data_url);
    base64::engine::general_purpose::STANDARD.decode(b64).map_err(err)
}

/// Önizleme kaydeder; dönen değer görüntülenecek yol.
#[tauri::command]
pub fn save_preview(state: State<AppState>, id: i64, data_url: String) -> Res<String> {
    let file = preview_thumb(&state.thumbs, id);
    fs::write(&file, decode_data_url(&data_url)?).map_err(err)?;
    let ver = now_ms();
    state.db.lock().unwrap().execute("UPDATE figures SET preview_ver=?, thumb='', thumb_src='' WHERE id=?", params![ver, id]).map_err(err)?;
    Ok(format!("{}?v={ver}", file.display()))
}

/// `value`: "" otomatik, ya da arşiv klasöründeki bir görselin tam yolu.
#[tauri::command]
pub fn set_cover(state: State<AppState>, id: i64, value: String) -> Res<()> {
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
    db.execute("UPDATE figures SET cover=?, cover_ver=?, thumb='', thumb_src='' WHERE id=?", params![cover, now_ms(), id]).map_err(err)?;
    Ok(())
}

pub fn store_cover(state: &AppState, id: i64, bytes: &[u8], ext: &str) -> Res<()> {
    let db = state.db.lock().unwrap();
    let old: String = db.query_row("SELECT cover FROM figures WHERE id=?", [id], |r| r.get(0)).map_err(err)?;
    if let Some(f) = old.strip_prefix("app:") {
        let _ = fs::remove_file(state.covers.join(f));
    }
    let name = format!("{id}_{}.{ext}", now_ms());
    fs::write(state.covers.join(&name), bytes).map_err(err)?;
    db.execute("UPDATE figures SET cover=?, cover_ver=?, thumb='', thumb_src='' WHERE id=?", params![format!("app:{name}"), now_ms(), id]).map_err(err)?;
    Ok(())
}

#[tauri::command]
pub fn save_cover_data(state: State<AppState>, id: i64, data_url: String) -> Res<()> {
    let bytes = decode_data_url(&data_url)?;
    let ext = web::image_ext(&bytes).ok_or("desteklenmeyen görsel türü")?;
    store_cover(&state, id, &bytes, ext)
}

#[tauri::command]
pub async fn search_images(q: String) -> Res<web::SearchResult> {
    tauri::async_runtime::spawn_blocking(move || web::search(&q)).await.map_err(err)?
}

/// İnternetteki görseli indirip kapak yapar. Dönen değer: yalnızca küçük resim indirilebildiyse true.
#[tauri::command]
pub async fn download_cover(app: AppHandle, id: i64, full: String, thumb: String, page: String) -> Res<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, ext, low) = web::download(&full, &thumb, &page)?;
        store_cover(&app.state::<AppState>(), id, &bytes, ext)?;
        Ok(low)
    })
    .await
    .map_err(err)?
}
