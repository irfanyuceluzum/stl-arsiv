//! Yedekleme: veritabanı, eklenen kapaklar ve önizlemeler tek bir zip dosyasında.
//! Arşivdeki STL dosyaları yedeğe girmez.
use crate::{db, state::*};
use rusqlite::Connection;
use serde::Serialize;
use std::{
    fs::{self, File},
    io,
    path::Path,
};
use tauri::{AppHandle, Manager};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const DB_NAME: &str = "arsiv.db";
const KEEP: usize = 7;

#[derive(Serialize)]
pub struct RestoreInfo {
    pub figures: i64,
    pub folders: Vec<String>,
}

fn snapshot(db: &Connection, dest: &Path) -> Res<()> {
    let _ = fs::remove_file(dest);
    db.execute("VACUUM INTO ?", [dest.display().to_string()]).map_err(err)?;
    Ok(())
}

fn stamp(db: &Connection, fmt: &str) -> Res<String> {
    db.query_row("SELECT strftime(?, 'now', 'localtime')", [fmt], |r| r.get(0)).map_err(err)
}

/// Günde bir kez veritabanının kopyasını `yedekler/` klasörüne alır, son 7 günü tutar.
pub fn daily(db: &Connection, data_dir: &Path) -> Res<()> {
    let dir = data_dir.join("yedekler");
    fs::create_dir_all(&dir).map_err(err)?;
    let file = dir.join(format!("gunluk-{}.db", stamp(db, "%Y-%m-%d")?));
    if !file.exists() {
        snapshot(db, &file)?;
    }
    let mut old: Vec<_> = fs::read_dir(&dir)
        .map_err(err)?
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("gunluk-")))
        .collect();
    old.sort();
    for p in old.iter().rev().skip(KEEP) {
        let _ = fs::remove_file(p);
    }
    Ok(())
}

fn write_zip(state: &AppState, dest: &Path) -> Res<()> {
    let tmp_db = state.data.join("yedek-gecici.db");
    snapshot(&state.db.lock().unwrap(), &tmp_db)?;
    // Yarım kalan yedek eskisinin üzerine yazmasın: önce yanına, sonra adını değiştir.
    let part = dest.with_extension("zip.part");
    let r = (|| -> Res<()> {
        let mut z = ZipWriter::new(File::create(&part).map_err(err)?);
        let opt = SimpleFileOptions::default().large_file(true);
        z.start_file(DB_NAME, opt).map_err(err)?;
        io::copy(&mut File::open(&tmp_db).map_err(err)?, &mut z).map_err(err)?;
        for (name, dir) in [("covers", &state.covers), ("thumbs", &state.thumbs)] {
            for e in fs::read_dir(dir).map_err(err)?.filter_map(Result::ok).filter(|e| e.path().is_file()) {
                z.start_file(format!("{name}/{}", e.file_name().to_string_lossy()), opt.compression_method(CompressionMethod::Stored)).map_err(err)?;
                io::copy(&mut File::open(e.path()).map_err(err)?, &mut z).map_err(err)?;
            }
        }
        z.finish().map_err(err)?.sync_all().map_err(err)?;
        fs::rename(&part, dest).map_err(err)
    })();
    let _ = fs::remove_file(&tmp_db);
    let _ = fs::remove_file(&part);
    r
}

fn read_zip(state: &AppState, src: &Path) -> Res<RestoreInfo> {
    let mut z = ZipArchive::new(File::open(src).map_err(err)?).map_err(|_| "Bu dosya bir STL Arşivi yedeği değil".to_string())?;
    let tmp_db = state.data.join("geri-yukleme-gecici.db");
    let r = (|| -> Res<RestoreInfo> {
        {
            let mut e = z.by_name(DB_NAME).map_err(|_| "Bu dosya bir STL Arşivi yedeği değil".to_string())?;
            io::copy(&mut e, &mut File::create(&tmp_db).map_err(err)?).map_err(err)?;
        }
        // Önce yedeği ayrı dosyada doğrula ve güncel şemaya geçir; bozuksa canlı veriye dokunulmaz.
        let incoming = Connection::open(&tmp_db).map_err(err)?;
        let ok: String = incoming.query_row("PRAGMA integrity_check", [], |r| r.get(0)).map_err(|_| "Yedekteki veritabanı bozuk".to_string())?;
        if ok != "ok" {
            return Err("Yedekteki veritabanı bozuk".into());
        }
        incoming.prepare("SELECT 1 FROM figures").map_err(|_| "Yedekte figür kaydı yok".to_string())?;
        let v: i64 = incoming.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(err)?;
        if v > db::VERSION {
            return Err("Bu yedek uygulamanın daha yeni bir sürümüyle alınmış; önce uygulamayı güncelle".into());
        }
        db::migrate(&incoming).map_err(err)?;

        let mut live = state.db.lock().unwrap();
        let dir = state.data.join("yedekler");
        fs::create_dir_all(&dir).map_err(err)?;
        snapshot(&live, &dir.join(format!("geri-yukleme-oncesi-{}.db", stamp(&live, "%Y-%m-%d-%H%M%S")?)))?;
        rusqlite::backup::Backup::new(&incoming, &mut live)
            .and_then(|b| b.run_to_completion(1000, std::time::Duration::ZERO, None))
            .map_err(err)?;
        for i in 0..z.len() {
            let mut e = z.by_index(i).map_err(err)?;
            let Some(p) = e.enclosed_name() else { continue };
            let (Some(dir), Some(name)) = (p.parent().and_then(|d| d.to_str()), p.file_name()) else { continue };
            let dest = match dir {
                "covers" => state.covers.join(name),
                "thumbs" => state.thumbs.join(name),
                _ => continue,
            };
            io::copy(&mut e, &mut File::create(dest).map_err(err)?).map_err(err)?;
        }
        Ok(RestoreInfo {
            figures: live.query_row("SELECT COUNT(*) FROM figures", [], |r| r.get(0)).map_err(err)?,
            folders: live.prepare("SELECT path FROM folders").map_err(err)?.query_map([], |r| r.get(0)).map_err(err)?.collect::<Result<_, _>>().map_err(err)?,
        })
    })();
    for ext in ["", "-wal", "-shm"] {
        let _ = fs::remove_file(format!("{}{ext}", tmp_db.display()));
    }
    r
}

#[tauri::command]
pub async fn backup_to(app: AppHandle, path: String) -> Res<u64> {
    tauri::async_runtime::spawn_blocking(move || {
        write_zip(&app.state::<AppState>(), Path::new(&path))?;
        fs::metadata(&path).map(|m| m.len()).map_err(err)
    })
    .await
    .map_err(err)?
}

/// Yedeği geri yükler. Şu anki veritabanı önce `yedekler/` klasörüne kopyalanır.
#[tauri::command]
pub async fn restore_from(app: AppHandle, path: String) -> Res<RestoreInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let info = read_zip(&state, Path::new(&path))?;
        state.writable.lock().unwrap().clear();
        for f in &info.folders {
            let _ = app.asset_protocol_scope().allow_directory(f, true);
        }
        Ok(info)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn state(name: &str) -> AppState {
        let data = std::env::temp_dir().join(format!("stl-arsiv-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        let (thumbs, covers) = (data.join("thumbs"), data.join("covers"));
        fs::create_dir_all(&thumbs).unwrap();
        fs::create_dir_all(&covers).unwrap();
        let conn = Connection::open(data.join(DB_NAME)).unwrap();
        db::migrate(&conn).unwrap();
        AppState { db: Mutex::new(conn), data, thumbs, covers, writable: Default::default() }
    }

    #[test]
    fn round_trip_and_bad_file() {
        let a = state("yedek-a");
        a.db.lock().unwrap().execute_batch("INSERT INTO folders(id,path) VALUES(1,'/a'); INSERT INTO figures(id,folder_id,uid,rel,name,notes) VALUES(5,1,'u','DC/B','Batman','not');").unwrap();
        fs::write(a.covers.join("5_1.jpg"), b"kapak").unwrap();
        let zip = a.data.join("yedek.zip");
        write_zip(&a, &zip).unwrap();

        let b = state("yedek-b");
        b.db.lock().unwrap().execute_batch("INSERT INTO folders(id,path) VALUES(9,'/eski');").unwrap();
        let bad = b.data.join("bozuk.zip");
        fs::write(&bad, b"zip degil").unwrap();
        assert!(read_zip(&b, &bad).is_err());
        assert_eq!(b.db.lock().unwrap().query_row("SELECT path FROM folders", [], |r| r.get::<_, String>(0)).unwrap(), "/eski");

        let info = read_zip(&b, &zip).unwrap();
        assert_eq!((info.figures, info.folders), (1, vec!["/a".to_string()]));
        assert_eq!(b.db.lock().unwrap().query_row("SELECT notes FROM figures WHERE id=5", [], |r| r.get::<_, String>(0)).unwrap(), "not");
        assert_eq!(fs::read(b.covers.join("5_1.jpg")).unwrap(), b"kapak");
        assert_eq!(fs::read_dir(b.data.join("yedekler")).unwrap().count(), 1);

        daily(&b.db.lock().unwrap(), &b.data).unwrap();
        daily(&b.db.lock().unwrap(), &b.data).unwrap();
        assert_eq!(fs::read_dir(b.data.join("yedekler")).unwrap().count(), 2);
        for s in [a, b] {
            // Windows açık dosyayı sildirmez: önce veritabanı kapansın.
            let data = s.data.clone();
            drop(s);
            fs::remove_dir_all(data).unwrap();
        }
    }
}
