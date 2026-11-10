// Klasör yapısından figür kataloğu çıkarır. Eski "Figür Arşivi"nin Katalog_Olustur.ps1
// kurallarının karşılığıdır; figür kimlikleri de onunla aynı hesaplanır, böylece eski
// durum/kapak/ölçü kayıtları birebir eşleşir.
//
//   kök/<kategori>/<figür>/...            her alt klasör bir figür
//   kök/<kategori>/<seri>/<figür>/...     seri klasörleri (Seri-mi kuralları)
//   kök/<kategori>/<dosya.stl>            kategori içindeki dosyalar tek başına kayıt
//   kök/Ev-Dekor ve Karışık/**/<dosya>    parça kategorisi: her 3D dosya ayrı kayıt
use regex::Regex;
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::LazyLock,
    time::UNIX_EPOCH,
};
use unicode_normalization::UnicodeNormalization;
use walkdir::WalkDir;

pub const PARCA_KAT: &str = "Ev-Dekor ve Karışık";
const IS_KLASORLERI: &[(&str, &str)] = &[("stl basılacak", "Basılacak"), ("Siteye Hazırlanacak Baskılar", "Siteye hazırlanacak")];
const BILINEN_SERILER: &[&str] = &[
    "Anime/Death Note",
    "Anime/Pokemon",
    "Oyunlar/Mortal Kombat",
    "Oyunlar/Resident Evil",
    "Oyunlar/Silent Hill",
    "Oyunlar/Silkroad Online",
];
const ATLA: &[&str] = &["_arsiv", "_gecici_silinecek", "System Volume Information", "RECYCLER", "Recycled", "lost+found"];
const COP: &[&str] = &[".ds_store", "desktop.ini", "thumbs.db"];

static TEKNIK_AD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(support|destek|^stl$|lys|lychee|chitubox|^base$|image|görsel|gorsel|^\d+$|textured|full|cut|piece|head|merged|^v\d|^all$|psup|mini|scale|uncut|split|parts?$|files?$)").unwrap()
});
static PARANTEZ: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s*\([^)]*\)").unwrap());
static DESTEKSIZ: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(non|un|no)[\s_\-]?supp|desteksiz|unsupported|no_supp").unwrap());
static DESTEKLI: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"pre[\s_\-]?supp|presupp|supported|destekli|psup|_sup\b|_sup\.|\bsup\b|\.lys$|\.chitubox$|\.ctb$").unwrap()
});
static GORSEL_ONCELIK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)görsel|gorsel|image|render|photo|preview|onizleme|önizleme").unwrap());

/// Dosya türü (eski uygulamadaki Tur()).
pub fn tur(name: &str) -> &'static str {
    let ext = Path::new(name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "stl" => "stl",
        "obj" => "obj",
        "3mf" => "3mf",
        "lys" => "lys",
        "chitubox" => "chitubox",
        "ctb" | "cbddlp" | "photon" | "pwmx" | "goo" => "dilim",
        "rar" | "zip" | "7z" => "arsiv",
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" => "gorsel",
        "step" | "stp" | "blend" | "ztl" => "diger3d",
        _ => "diger",
    }
}

pub fn is_3d(t: &str) -> bool {
    matches!(t, "stl" | "lys" | "chitubox" | "dilim" | "3mf" | "obj")
}

fn cop_mu(name: &str) -> bool {
    name.starts_with("._") || COP.contains(&name.to_lowercase().as_str())
}

fn nfc(s: &str) -> String {
    s.nfc().collect()
}

/// Windows'ta ad sonundaki boşluk/nokta kullanılamadığından bu karakterler U+F028/U+F029 olarak
/// saklanır; macOS'un NTFS sürücüsü ise onları yeniden boşluk/nokta gösterir. Kimlik iki sistemde
/// de aynı çıksın diye her parçanın sonundaki boşluk/noktalar Windows biçimine çevrilir.
fn windows_form(rel: &str) -> String {
    rel.split('/')
        .map(|seg| {
            let body = seg.trim_end_matches([' ', '.']);
            let tail: String = seg[body.len()..].chars().map(|c| if c == ' ' { '\u{f028}' } else { '\u{f029}' }).collect();
            format!("{body}{tail}")
        })
        .collect::<Vec<_>>()
        .join("/")
}

/// Eski "Figür Arşivi"nin yazdığı yolu bu sistemde diskte görünen biçime çevirir.
pub fn local_form(rel: &str) -> String {
    if cfg!(windows) {
        rel.to_string()
    } else {
        rel.replace('\u{f028}', " ").replace('\u{f029}', ".")
    }
}

/// Eski uygulamanın kimliği: MD5(ToLowerInvariant(göreli yol)) ilk 10 hane.
/// .NET'in ToLowerInvariant'ı "İ" harfine dokunmaz; burada da aynısı yapılır.
pub fn uid(rel: &str) -> String {
    let low: String = windows_form(&nfc(rel))
        .chars()
        .flat_map(|c| if c == 'İ' { vec![c] } else { c.to_lowercase().collect() })
        .collect();
    format!("{:x}", md5::compute(low.as_bytes()))[..10].to_string()
}

/// Görüntülenecek ad: Windows'un özel karakterleri boşluk/noktaya, sondaki boşluklar kırpılır.
fn display_name(s: &str) -> String {
    s.replace('\u{f028}', " ").replace('\u{f029}', ".").trim().to_string()
}

fn gizli(p: &Path, name: &str) -> bool {
    if name.starts_with('.') || name.starts_with('$') {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        const SYSTEM: u32 = 0x4;
        if let Ok(m) = fs::metadata(p) {
            return m.file_attributes() & (HIDDEN | SYSTEM) != 0;
        }
    }
    let _ = p;
    false
}

fn alt_klasorler(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    v.sort();
    v
}

fn dosyalar_dogrudan(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.path())
        .collect();
    v.sort();
    v
}

fn ad(p: &Path) -> String {
    nfc(&p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default())
}

#[derive(Default, Debug)]
pub struct Entry {
    pub rel: String,
    pub name: String,
    pub kategori: String,
    pub seri: String,
    pub is_tag: String,
    pub tek: bool,
    pub parca: bool,
    pub size: u64,
    pub mtime: i64,
    pub types: BTreeMap<String, u32>,
    pub destekli: bool,
    pub desteksiz: bool,
    pub images: Vec<String>,
    pub files: Vec<(String, u64)>,
    pub first_3mf: Option<PathBuf>,
}

pub struct Scanner<'a> {
    pub root: &'a Path,
    pub skip: Vec<String>,
}

impl Scanner<'_> {
    fn goreli(&self, p: &Path) -> String {
        nfc(&p.strip_prefix(self.root).unwrap_or(p).to_string_lossy().replace('\\', "/"))
    }

    fn figur(&self, dir: &Path, kategori: &str, seri: &str, is_tag: &str, tek: Option<&Path>) -> Entry {
        let mut e = Entry {
            rel: self.goreli(dir),
            kategori: kategori.into(),
            seri: seri.into(),
            is_tag: is_tag.into(),
            tek: tek.is_some(),
            ..Default::default()
        };
        let liste: Vec<PathBuf> = match tek {
            Some(f) => vec![f.to_path_buf()],
            None => WalkDir::new(dir)
                .into_iter()
                .filter_entry(|x| x.depth() == 0 || !x.file_type().is_dir() || !x.file_name().to_string_lossy().starts_with('.'))
                .filter_map(Result::ok)
                .filter(|x| x.file_type().is_file())
                .map(|x| x.into_path())
                .collect(),
        };
        let mut gorseller: Vec<(String, u64, bool)> = vec![];
        for f in &liste {
            let name = ad(f);
            if cop_mu(&name) {
                continue;
            }
            let Ok(m) = fs::metadata(f) else { continue };
            let t = tur(&name);
            *e.types.entry(t.into()).or_default() += 1;
            e.size += m.len();
            let mt = m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0);
            e.mtime = e.mtime.max(mt);
            let ic = if tek.is_some() { name.clone() } else { nfc(&f.strip_prefix(dir).unwrap_or(f).to_string_lossy().replace('\\', "/")) };
            if t == "gorsel" && m.len() >= 12 * 1024 {
                gorseller.push((self.goreli(f), m.len(), GORSEL_ONCELIK.is_match(&ic)));
            }
            if t == "3mf" && e.first_3mf.is_none() {
                e.first_3mf = Some(f.clone());
            }
            if is_3d(t) {
                let p = ic.to_lowercase();
                if DESTEKSIZ.is_match(&p) {
                    e.desteksiz = true;
                } else if DESTEKLI.is_match(&p) {
                    e.destekli = true;
                } else {
                    e.desteksiz = true;
                }
            }
            e.files.push((ic, m.len()));
        }
        gorseller.sort_by(|a, b| b.2.cmp(&a.2).then(b.1.cmp(&a.1)));
        e.images = gorseller.into_iter().take(16).map(|g| g.0).collect();
        e.files.sort_by_key(|f| f.0.to_lowercase());
        e.name = display_name(&match tek {
            Some(f) => nfc(&f.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()),
            None => ad(dir),
        });
        e
    }

    fn seri_mi(&self, kat: &str, dir: &Path) -> bool {
        let name = ad(dir);
        if BILINEN_SERILER.contains(&format!("{kat}/{name}").as_str()) {
            return true;
        }
        if name.contains(" - ") {
            return false;
        }
        let alt = alt_klasorler(dir);
        if alt.len() < 2 {
            return false;
        }
        if dosyalar_dogrudan(dir).iter().any(|f| !matches!(tur(&ad(f)), "gorsel" | "diger")) {
            return false;
        }
        alt.iter().all(|a| {
            let n = PARANTEZ.replace_all(&ad(a), "").trim().to_string();
            n.contains(" - ") || !TEKNIK_AD.is_match(&n)
        })
    }

    /// Kökü gezer, her kaydı bulunduğu anda `out`a verir.
    pub fn run(&self, mut out: impl FnMut(Entry), mut progress: impl FnMut(&str)) {
        let kok_ad = ad(self.root);
        for kd in alt_klasorler(self.root) {
            let kat = ad(&kd);
            if ATLA.contains(&kat.as_str()) || self.skip.iter().any(|s| s == &kat) || gizli(&kd, &kat) {
                continue;
            }
            progress(&kat);
            let is_tag = IS_KLASORLERI.iter().find(|(k, _)| *k == kat).map(|(_, v)| *v).unwrap_or("");

            if kat == PARCA_KAT {
                for w in WalkDir::new(&kd).into_iter().filter_map(Result::ok).filter(|x| x.file_type().is_file()) {
                    let f = w.path();
                    let rel = self.goreli(f);
                    let name = ad(f);
                    if rel.contains("3D Dışı Belgeler") || name.starts_with("._") {
                        continue;
                    }
                    if !matches!(tur(&name), "stl" | "3mf" | "obj" | "lys" | "chitubox") {
                        continue;
                    }
                    let mut e = self.figur(f, &kat, "", "", Some(f));
                    e.parca = true;
                    let ust = f.parent().unwrap_or(&kd);
                    if ust != kd {
                        e.seri = ad(ust);
                    }
                    out(e);
                }
                continue;
            }

            for d in alt_klasorler(&kd) {
                if ad(&d).starts_with('.') {
                    continue;
                }
                if self.seri_mi(&kat, &d) {
                    let seri = ad(&d);
                    for sd in alt_klasorler(&d) {
                        progress(&format!("{kat}/{seri}/{}", ad(&sd)));
                        out(self.figur(&sd, &kat, &seri, is_tag, None));
                    }
                } else {
                    progress(&format!("{kat}/{}", ad(&d)));
                    out(self.figur(&d, &kat, "", is_tag, None));
                }
            }
            self.tekler(&kd, &kat, is_tag, &mut out);
        }
        // Kökün kendisindeki model dosyaları (düz bir STL klasörü eklendiyse).
        self.tekler(self.root, &kok_ad, "", &mut out);
    }

    fn tekler(&self, dir: &Path, kat: &str, is_tag: &str, out: &mut impl FnMut(Entry)) {
        for f in dosyalar_dogrudan(dir) {
            let name = ad(&f);
            if name.starts_with("._") {
                continue;
            }
            if matches!(tur(&name), "stl" | "3mf" | "obj" | "lys" | "chitubox" | "dilim" | "arsiv") {
                out(self.figur(&f, kat, "", is_tag, Some(&f)));
            }
        }
    }
}

/// Eski uygulamanın kök/_arsiv/onizleme klasöründeki önizlemeler (kimlik → var mı).
pub fn legacy_previews(root: &Path) -> HashSet<String> {
    fs::read_dir(root.join("_arsiv").join("onizleme"))
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|e| e.file_name().to_string_lossy().to_string())
        .filter_map(|n| n.strip_suffix(".png").map(String::from))
        .collect()
}

/// 3MF (zip) içindeki küçük resmi çıkarır. Önbellek 3MF'den yeniyse yeniden yazmaz.
pub fn extract_3mf_thumb(mf: &Path, dest: &Path) -> bool {
    let newer = |a: &Path, b: &Path| -> bool {
        match (fs::metadata(a).and_then(|m| m.modified()), fs::metadata(b).and_then(|m| m.modified())) {
            (Ok(x), Ok(y)) => x >= y,
            _ => false,
        }
    };
    if dest.exists() && newer(dest, mf) {
        return true;
    }
    let Ok(file) = fs::File::open(mf) else { return false };
    let Ok(mut z) = zip::ZipArchive::new(file) else { return false };
    let names: Vec<String> = z.file_names().map(String::from).collect();
    let pick = ["Metadata/plate_1.png", "Metadata/thumbnail.png", "Thumbnails/thumbnail.png", "Metadata/plate_1_small.png"]
        .iter()
        .find_map(|want| names.iter().find(|n| n.trim_start_matches('/').eq_ignore_ascii_case(want)).cloned())
        .or_else(|| {
            let mut pngs: Vec<(String, u64)> = names
                .iter()
                .filter(|n| n.to_lowercase().ends_with(".png"))
                .filter_map(|n| z.by_name(n).ok().map(|f| (n.clone(), f.size())))
                .collect();
            pngs.sort_by(|a, b| b.1.cmp(&a.1));
            pngs.into_iter().next().map(|p| p.0)
        });
    let Some(name) = pick else { return false };
    let Ok(mut entry) = z.by_name(&name) else { return false };
    let mut buf = vec![];
    if entry.read_to_end(&mut buf).is_err() {
        return false;
    }
    fs::write(dest, buf).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uid_matches_legacy() {
        // Eski katalogdan alınan örnekler.
        assert_eq!(uid("Anime/Afro Samurai"), "071846c706");
        assert_eq!(uid("Anime/Death Note/Light Yagami"), "6a92007314");
        assert_eq!(uid("Anime/My Hero Academia - Izuku Midoriya (Deku)"), "365e2e2000");
        assert_eq!(uid("Siteye Hazırlanacak Baskılar/KİNGSLAYER HAND"), "62640fe100");
        // Windows'ta U+F028 ile biten, Mac'te boşlukla biten klasör: ikisi de aynı kimlik
        assert_eq!(uid("Japon Savaşçılar/Samurai Figure  Pre-Supported\u{f028}"), "fa10c3f92b");
        assert_eq!(uid("Japon Savaşçılar/Samurai Figure  Pre-Supported "), "fa10c3f92b");
        assert_eq!(local_form("A/B Pre-Supported\u{f028}/Görseller/k.jpg"), if cfg!(windows) { "A/B Pre-Supported\u{f028}/Görseller/k.jpg" } else { "A/B Pre-Supported /Görseller/k.jpg" });
    }

    #[test]
    fn support_detection() {
        assert!(DESTEKSIZ.is_match("figure/unsupported/head.stl"));
        assert!(DESTEKLI.is_match("figure/presupported/head.stl"));
        assert!(DESTEKLI.is_match("figure/head.lys"));
        assert!(!DESTEKLI.is_match("figure/head.stl"));
    }
}
