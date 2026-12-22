//! Eski "Figür Arşivi" uygulamasının verilerini içe aktarma.
use crate::{catalog, figures::STATUSES, paths::safe_rel, scan::has_user_data, state::*};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::{collections::HashMap, fs, path::Path};

/// Eski "Figür Arşivi"nin kök/_arsiv/kullanici.json dosyasındaki durum, not, kapak ve ölçüleri alır.
pub fn import_legacy(db: &Connection, folder_id: i64, root: &Path) -> Res<i64> {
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
