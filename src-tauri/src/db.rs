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
            let has_col: bool = db.prepare("SELECT 1 FROM pragma_table_info('folders') WHERE name='legacy_imported'")?.exists([])?;
            if !has_col {
                db.execute_batch("ALTER TABLE folders ADD COLUMN legacy_imported INTEGER NOT NULL DEFAULT 0;")?;
            }
        }
    }
    db.execute_batch(SCHEMA)?;
    db.execute_batch("PRAGMA user_version = 2;")?;
    Ok(())
}
