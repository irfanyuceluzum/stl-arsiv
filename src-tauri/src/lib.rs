//! STL Arşivi arka ucu: modüller, başlatma ve arayüze açılan komutlar.
mod backup;
mod catalog;
mod covers;
mod db;
mod duplicates;
mod figures;
mod files;
mod inbox;
mod legacy;
mod measure;
mod paths;
mod sales;
mod scan;
mod settings;
mod state;
mod stl;
mod thumbs;
mod web;

use rusqlite::Connection;
use state::AppState;
use std::{collections::HashMap, fs, sync::Mutex};
use tauri::Manager;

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
            let conn = Connection::open(dir.join("arsiv.db"))?;
            // Sürüm geçişinden önce günün yedeği alınır.
            if let Err(e) = backup::daily(&conn, &dir) {
                eprintln!("günlük yedek alınamadı: {e}");
            }
            db::migrate(&conn)?;
            let roots: Vec<String> =
                conn.prepare("SELECT path FROM folders")?.query_map([], |r| r.get(0))?.collect::<Result<_, _>>()?;
            for r in roots {
                let _ = app.asset_protocol_scope().allow_directory(&r, true);
            }
            app.manage(AppState { db: Mutex::new(conn), data: dir, thumbs, covers, writable: Mutex::new(HashMap::new()) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            scan::list_folders,
            scan::add_folder,
            scan::remove_folder,
            scan::relocate_folder,
            scan::scan_all,
            thumbs::cache_thumbs,
            sales::list_sales,
            sales::save_sale,
            sales::delete_sale,
            duplicates::find_duplicates,
            duplicates::cancel_duplicates,
            duplicates::delete_duplicate,
            backup::backup_to,
            backup::restore_from,
            figures::list_figures,
            figures::get_figure,
            figures::set_status,
            figures::status_log,
            figures::set_notes,
            figures::set_fav,
            figures::add_tag,
            figures::remove_tag,
            figures::forget_missing,
            figures::delete_figure,
            figures::search_files,
            files::read_file,
            files::open_file,
            files::reveal_file,
            files::write_text,
            covers::save_preview,
            covers::set_cover,
            covers::save_cover_data,
            covers::search_images,
            covers::download_cover,
            measure::measure,
            measure::set_olcu,
            measure::set_part_sel,
            settings::get_setting,
            settings::set_setting,
            inbox::inbox_list,
            inbox::inbox_place,
            inbox::inbox_ignore
        ])
        .run(tauri::generate_context!())
        .expect("uygulama başlatılamadı");
}
