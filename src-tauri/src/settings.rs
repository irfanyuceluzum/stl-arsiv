//! Anahtar-değer ayarları (JSON).
use crate::state::*;
use rusqlite::{params, OptionalExtension};
use serde_json::Value;
use tauri::State;

#[tauri::command]
pub fn get_setting(state: State<AppState>, key: String) -> Res<Option<Value>> {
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
pub fn set_setting(state: State<AppState>, key: String, value: Value) -> Res<()> {
    state
        .db
        .lock()
        .unwrap()
        .execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?,?)", params![key, value.to_string()])
        .map_err(err)?;
    Ok(())
}
