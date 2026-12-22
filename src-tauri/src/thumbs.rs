//! Çevrimdışı kart görselleri: arşiv diskindeki kapakların küçük kopyaları uygulama
//! klasöründe tutulur. Disk takılı değilken arşiv görselli kalır, yavaş diskte ızgara hızlanır.
use crate::{paths::*, state::*};
use image::{DynamicImage, ImageDecoder, ImageReader};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    io::BufWriter,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::UNIX_EPOCH,
};
use tauri::{AppHandle, Emitter, Manager};

const MAX_W: u32 = 480;
const MAX_H: u32 = 600;

#[derive(Serialize, Clone)]
struct Ready {
    id: i64,
    thumb: Option<String>,
}

struct Job {
    id: i64,
    root: PathBuf,
    candidates: Vec<PathBuf>,
    current: String,
    source: String,
}

/// Diskteki görsel adayları, karttaki öncelik sırasıyla. Kart zaten yerel bir görsel
/// (eklenen kapak, çizilen önizleme) ya da internet adresi gösteriyorsa boş döner.
fn disk_candidates(root: &Path, uid: &str, cover: &str, preview: bool, images: &[String], legacy: bool) -> Vec<PathBuf> {
    if cover.starts_with("app:") || cover.starts_with("url:") {
        return vec![];
    }
    let mut out: Vec<PathBuf> = cover.strip_prefix("rel:").filter(|r| safe_rel(r)).map(|r| join_rel(root, r)).into_iter().collect();
    if preview {
        return out;
    }
    out.extend(images.iter().filter(|r| safe_rel(r)).map(|r| join_rel(root, r)));
    if legacy {
        out.push(join_rel(root, &format!("_arsiv/onizleme/{uid}.png")));
    }
    out
}

fn jobs(db: &Connection, ids: Option<&[i64]>) -> rusqlite::Result<Vec<Job>> {
    let mut st = db.prepare(
        "SELECT g.id, f.path, g.uid, g.cover, g.preview_ver, g.images, g.legacy_preview, g.thumb, g.thumb_src
         FROM figures g JOIN folders f ON f.id=g.folder_id WHERE g.missing=0",
    )?;
    let rows = st.query_map([], |r| {
        let root = PathBuf::from(r.get::<_, String>(1)?);
        let images: Vec<String> = serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default();
        Ok(Job {
            id: r.get(0)?,
            candidates: disk_candidates(&root, &r.get::<_, String>(2)?, &r.get::<_, String>(3)?, r.get::<_, i64>(4)? > 0, &images, r.get(6)?),
            root,
            current: r.get(7)?,
            source: r.get(8)?,
        })
    })?;
    let all: Vec<Job> = rows.collect::<Result<_, _>>()?;
    Ok(all.into_iter().filter(|j| ids.is_none_or(|ids| ids.contains(&j.id))).collect())
}

/// Kaynağı tanımlayan iz: yol + boyut + değişiklik zamanı. Aynıysa yeniden üretilmez.
fn fingerprint(p: &Path) -> Option<String> {
    let m = fs::metadata(p).ok()?;
    let t = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some(format!("{}|{}|{t}", p.display(), m.len()))
}

/// Görseli küçültüp kaydeder; saydamlık varsa PNG, yoksa JPEG. Dönen değer dosya adı.
fn shrink(src: &Path, dir: &Path, id: i64) -> Option<String> {
    let mut dec = ImageReader::open(src).ok()?.with_guessed_format().ok()?.into_decoder().ok()?;
    let orientation = dec.orientation().ok();
    let mut img = DynamicImage::from_decoder(dec).ok()?;
    if let Some(o) = orientation {
        img.apply_orientation(o);
    }
    if img.width() > MAX_W || img.height() > MAX_H {
        img = img.resize(MAX_W, MAX_H, image::imageops::FilterType::Triangle);
    }
    let alpha = img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p.0[3] < 250);
    let name = format!("c_{id}.{}", if alpha { "png" } else { "jpg" });
    let out = BufWriter::new(fs::File::create(dir.join(&name)).ok()?);
    if alpha {
        img.write_with_encoder(image::codecs::png::PngEncoder::new(out)).ok()?;
    } else {
        DynamicImage::ImageRgb8(img.to_rgb8()).write_with_encoder(image::codecs::jpeg::JpegEncoder::new_with_quality(out, 85)).ok()?;
    }
    Some(name)
}

static RUNNING: AtomicBool = AtomicBool::new(false);

fn cache_blocking(app: &AppHandle, ids: Option<Vec<i64>>) -> Res<usize> {
    let state = app.state::<AppState>();
    let list = jobs(&state.db.lock().unwrap(), ids.as_deref()).map_err(err)?;
    let roots: HashSet<PathBuf> = list.iter().map(|j| j.root.clone()).filter(|r| fs::read_dir(r).is_ok()).collect();
    let mut made = 0;
    for j in list.into_iter().filter(|j| roots.contains(&j.root)) {
        let mut result = None;
        for c in &j.candidates {
            let Some(fp) = fingerprint(c) else { continue };
            if fp == j.source && state.thumbs.join(j.current.split("?v=").next().unwrap_or("")).is_file() {
                result = Some((j.current.clone(), fp));
                break;
            }
            if let Some(name) = shrink(c, &state.thumbs, j.id) {
                made += 1;
                result = Some((format!("{name}?v={}", now_ms()), fp));
                break;
            }
        }
        // Disk tam bu sırada çıkarıldıysa eldeki kopyaları silme.
        if result.is_none() && !j.candidates.is_empty() && fs::read_dir(&j.root).is_err() {
            continue;
        }
        let (thumb, source) = result.unwrap_or_default();
        if thumb == j.current {
            continue;
        }
        // Bu arada kapak değiştirildiyse (thumb boşaltılır) eski sonucu yazma.
        let n = state
            .db
            .lock()
            .unwrap()
            .execute("UPDATE figures SET thumb=?, thumb_src=? WHERE id=? AND thumb=?", params![thumb, source, j.id, j.current])
            .map_err(err)?;
        if n > 0 {
            let _ = app.emit("thumb-ready", Ready { id: j.id, thumb: thumb_path(&state.thumbs, &thumb) });
        }
    }
    Ok(made)
}

/// Veritabanındaki "c_12.jpg?v=…" değerini görüntülenecek tam yola çevirir.
pub fn thumb_path(thumbs: &Path, thumb: &str) -> Option<String> {
    (!thumb.is_empty()).then(|| thumbs.join(thumb).display().to_string())
}

/// Eksik ya da eskimiş kart görsellerini üretir. `ids` boşsa bütün arşiv.
#[tauri::command]
pub async fn cache_thumbs(app: AppHandle, ids: Option<Vec<i64>>) -> Res<usize> {
    // Tüm arşiv için aynı anda tek iş yeter; tek figürlük istekler beklemeden çalışır.
    let whole = ids.is_none();
    if whole && RUNNING.swap(true, Ordering::SeqCst) {
        return Ok(0);
    }
    let r = tauri::async_runtime::spawn_blocking(move || cache_blocking(&app, ids)).await.map_err(err);
    if whole {
        RUNNING.store(false, Ordering::SeqCst);
    }
    r?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shrink_keeps_aspect_and_alpha() {
        let d = std::env::temp_dir().join(format!("stl-arsiv-thumb-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        image::RgbImage::from_pixel(1200, 800, image::Rgb([200, 30, 30])).save(d.join("a.jpg")).unwrap();
        image::RgbaImage::from_pixel(300, 300, image::Rgba([0, 0, 0, 0])).save(d.join("b.png")).unwrap();
        fs::write(d.join("bozuk.jpg"), b"gorsel degil").unwrap();
        assert_eq!(shrink(&d.join("a.jpg"), &d, 1).as_deref(), Some("c_1.jpg"));
        assert_eq!(image::image_dimensions(d.join("c_1.jpg")).unwrap(), (480, 320));
        assert_eq!(shrink(&d.join("b.png"), &d, 2).as_deref(), Some("c_2.png"));
        assert_eq!(shrink(&d.join("bozuk.jpg"), &d, 3), None);
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn local_images_need_no_cache() {
        let r = Path::new("/a");
        let im = vec!["DC/x/k.jpg".to_string()];
        assert!(disk_candidates(r, "u", "app:1.jpg", false, &im, false).is_empty());
        assert!(disk_candidates(r, "u", "", true, &im, false).is_empty());
        assert_eq!(disk_candidates(r, "u", "rel:DC/x/s.jpg", false, &im, true).len(), 3);
        assert!(disk_candidates(r, "u", "rel:../gizli.jpg", true, &im, false).is_empty());
    }
}
