//! Veritabanı şeması ve sürüm geçişleri.
use rusqlite::Connection;

pub const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS folders(
  id INTEGER PRIMARY KEY,
  path TEXT UNIQUE NOT NULL,
  legacy_imported INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS figures(
  id INTEGER PRIMARY KEY,
  folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  uid TEXT NOT NULL,
  rel TEXT NOT NULL,
  name TEXT NOT NULL,
  kategori TEXT NOT NULL DEFAULT '',
  seri TEXT NOT NULL DEFAULT '',
  is_tag TEXT NOT NULL DEFAULT '',
  tek INTEGER NOT NULL DEFAULT 0,
  parca INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  types TEXT NOT NULL DEFAULT '{}',
  destekli INTEGER NOT NULL DEFAULT 0,
  desteksiz INTEGER NOT NULL DEFAULT 0,
  images TEXT NOT NULL DEFAULT '[]',
  files TEXT NOT NULL DEFAULT '[]',
  file_count INTEGER NOT NULL DEFAULT 0,
  stl_count INTEGER NOT NULL DEFAULT 0,
  stl_size INTEGER NOT NULL DEFAULT 0,
  mf3 INTEGER NOT NULL DEFAULT 0,
  legacy_preview INTEGER NOT NULL DEFAULT 0,
  preview_ver INTEGER NOT NULL DEFAULT 0,
  cover TEXT NOT NULL DEFAULT '',
  cover_ver INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'yeni',
  status_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  fav INTEGER NOT NULL DEFAULT 0,
  ml REAL,
  h REAL,
  part_sel TEXT,
  thumb TEXT NOT NULL DEFAULT '',
  thumb_src TEXT NOT NULL DEFAULT '',
  missing INTEGER NOT NULL DEFAULT 0,
  seen INTEGER NOT NULL DEFAULT 0,
  added_gen INTEGER NOT NULL DEFAULT 0,
  added_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(folder_id, rel)
);
CREATE INDEX IF NOT EXISTS figures_uid ON figures(folder_id, uid);
CREATE TABLE IF NOT EXISTS tags(
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS figure_tags(
  figure_id INTEGER NOT NULL REFERENCES figures(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY(figure_id, tag_id)
);
CREATE TABLE IF NOT EXISTS status_log(
  id INTEGER PRIMARY KEY,
  figure_id INTEGER NOT NULL REFERENCES figures(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY,
  figure_id INTEGER REFERENCES figures(id) ON DELETE SET NULL,
  figure_name TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1,
  price REAL NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  customer TEXT NOT NULL DEFAULT '',
  sold_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS stl_cache(
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  mtime INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
";

/// Şema sürümü. v3: satışlar ve çevrimdışı kart görselleri.
pub const VERSION: i64 = 3;

fn add_column(db: &Connection, table: &str, col: &str, def: &str) -> rusqlite::Result<()> {
    let has = db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name=?")?.exists([table, col])?;
    if !has {
        db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {def};"))?;
    }
    Ok(())
}

/// v1 her STL'yi ayrı model olarak tutuyordu; v2'de birim figür klasörü.
/// v1'de kullanıcı verisi (durum/not/etiket) tutulmadığından eski tablolar atılır, klasörler kalır.
pub fn migrate(db: &Connection) -> rusqlite::Result<()> {
    let v: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if v < 2 {
        db.execute_batch(
            "PRAGMA foreign_keys = OFF;
             DROP TABLE IF EXISTS model_tags;
             DROP TABLE IF EXISTS status_log;
             DROP TABLE IF EXISTS models;
             PRAGMA foreign_keys = ON;",
        )?;
        let has_folders: bool = db.prepare("SELECT 1 FROM sqlite_master WHERE name='folders'")?.exists([])?;
        if has_folders {
            add_column(db, "folders", "legacy_imported", "INTEGER NOT NULL DEFAULT 0")?;
        }
    }
    db.execute_batch(SCHEMA)?;
    for col in ["thumb", "thumb_src"] {
        add_column(db, "figures", col, "TEXT NOT NULL DEFAULT ''")?;
    }
    db.pragma_update(None, "user_version", VERSION)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v2_keeps_user_data() {
        let db = Connection::open_in_memory().unwrap();
        // v2 şeması: yeni sütun ve tablo olmadan
        let v2 = SCHEMA.replace("  thumb TEXT NOT NULL DEFAULT '',\n  thumb_src TEXT NOT NULL DEFAULT '',\n", "");
        db.execute_batch(&v2).unwrap();
        db.execute_batch("DROP TABLE sales; PRAGMA user_version=2; INSERT INTO folders(id,path) VALUES(1,'/a'); INSERT INTO figures(folder_id,uid,rel,name,status) VALUES(1,'u','x','X','boyandi');").unwrap();
        migrate(&db).unwrap();
        migrate(&db).unwrap();
        let r: (String, String) = db.query_row("SELECT status, thumb FROM figures", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(r, ("boyandi".into(), String::new()));
        assert_eq!(db.query_row("SELECT COUNT(*) FROM sales", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        assert_eq!(db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0)).unwrap(), VERSION);
    }
}
