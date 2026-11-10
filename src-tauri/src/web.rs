// Kapak için internette görsel arama. Eski uygulamadaki gibi Bing görsel sonuç sayfası
// okunur, 3'ten az sonuç gelirse DuckDuckGo'ya düşülür. İkisi de resmi bir API değildir;
// sayfa yapıları değişirse arama boş döner, uygulamanın geri kalanı etkilenmez.
use regex::Regex;
use serde::Serialize;
use std::{io::Read, sync::LazyLock, time::Duration};

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0";
const MAX_IMAGE: u64 = 25 * 1024 * 1024;

#[derive(Serialize)]
pub struct Hit {
    pub thumb: String,
    pub full: String,
    pub title: String,
    pub page: String,
}

#[derive(Serialize)]
pub struct SearchResult {
    pub source: &'static str,
    pub hits: Vec<Hit>,
}

fn client() -> reqwest::Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .user_agent(UA)
        .timeout(Duration::from_secs(20))
        .build()
}

fn get_text(c: &reqwest::blocking::Client, url: &str, referer: &str) -> Result<String, String> {
    let mut r = c
        .get(url)
        .header("Accept", "text/html,application/json,*/*;q=0.8")
        .header("Accept-Language", "tr-TR,tr;q=0.9,en;q=0.8");
    if !referer.is_empty() {
        r = r.header("Referer", referer);
    }
    r.send().and_then(|x| x.text()).map_err(|e| e.to_string())
}

fn html_decode(s: &str) -> String {
    s.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

static BING_M: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\sm="(\{[^"]+\})""#).unwrap());
static DDG_VQD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"vqd=["']?([\d-]+)"#).unwrap());

fn bing(c: &reqwest::blocking::Client, q: &str) -> Result<Vec<Hit>, String> {
    let url = reqwest::Url::parse_with_params(
        "https://www.bing.com/images/async",
        &[("q", q), ("first", "0"), ("count", "60"), ("mmasync", "1"), ("adlt", "moderate"), ("setlang", "tr")],
    )
    .map_err(|e| e.to_string())?;
    let html = get_text(c, url.as_str(), "https://www.bing.com/images")?;
    Ok(BING_M
        .captures_iter(&html)
        .filter_map(|m| serde_json::from_str::<serde_json::Value>(&html_decode(&m[1])).ok())
        .filter_map(|j| {
            let s = |k: &str| j.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            (!s("murl").is_empty() && !s("turl").is_empty()).then(|| Hit { thumb: s("turl"), full: s("murl"), title: s("t"), page: s("purl") })
        })
        .collect())
}

fn ddg(c: &reqwest::blocking::Client, q: &str) -> Result<Vec<Hit>, String> {
    let home = reqwest::Url::parse_with_params("https://duckduckgo.com/", &[("q", q), ("iax", "images"), ("ia", "images")])
        .map_err(|e| e.to_string())?;
    let page = get_text(c, home.as_str(), "")?;
    let Some(vqd) = DDG_VQD.captures(&page).map(|m| m[1].to_string()) else { return Ok(vec![]) };
    let url = reqwest::Url::parse_with_params(
        "https://duckduckgo.com/i.js",
        &[("l", "tr-tr"), ("o", "json"), ("q", q), ("vqd", vqd.as_str()), ("f", ",,,,,"), ("p", "1")],
    )
    .map_err(|e| e.to_string())?;
    let j: serde_json::Value = serde_json::from_str(&get_text(c, url.as_str(), "https://duckduckgo.com/")?).map_err(|e| e.to_string())?;
    Ok(j["results"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| {
            let s = |k: &str| r.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
            Hit { thumb: s("thumbnail"), full: s("image"), title: s("title"), page: s("url") }
        })
        .filter(|h| !h.full.is_empty())
        .collect())
}

pub fn search(q: &str) -> Result<SearchResult, String> {
    let c = client().map_err(|e| e.to_string())?;
    let b = bing(&c, q).unwrap_or_default();
    if b.len() >= 3 {
        return Ok(SearchResult { source: "Bing", hits: b });
    }
    match ddg(&c, q) {
        Ok(d) if !d.is_empty() => Ok(SearchResult { source: "DuckDuckGo", hits: d }),
        Ok(_) => Ok(SearchResult { source: "Bing", hits: b }),
        Err(e) if b.is_empty() => Err(format!("Arama yapılamadı: {e}")),
        Err(_) => Ok(SearchResult { source: "Bing", hits: b }),
    }
}

/// Dosyanın ilk baytlarından görsel türü.
pub fn image_ext(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(&[0xFF, 0xD8]) {
        Some("jpg")
    } else if b.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        Some("png")
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("webp")
    } else if b.starts_with(b"GIF") {
        Some("gif")
    } else {
        None
    }
}

fn fetch(c: &reqwest::blocking::Client, url: &str, referer: &str) -> Result<Vec<u8>, String> {
    let mut r = c.get(url).header("Accept", "image/avif,image/webp,image/*,*/*;q=0.8");
    if !referer.is_empty() {
        r = r.header("Referer", referer);
    }
    let resp = r.send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let mut buf = vec![];
    resp.take(MAX_IMAGE + 1).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.len() as u64 > MAX_IMAGE {
        return Err("Görsel çok büyük".into());
    }
    Ok(buf)
}

/// Büyük görseli dener, olmazsa küçük resme düşer. (bytes, uzantı, yalnızca küçük mü)
pub fn download(full: &str, thumb: &str, page: &str) -> Result<(Vec<u8>, &'static str, bool), String> {
    let c = client().map_err(|e| e.to_string())?;
    let mut last = String::from("Görsel indirilemedi");
    for (url, low) in [(full, false), (thumb, true)] {
        if url.is_empty() {
            continue;
        }
        match fetch(&c, url, page) {
            Ok(b) => match image_ext(&b) {
                Some(ext) => return Ok((b, ext, low)),
                None => last = "İndirilen dosya bir görsel değil".into(),
            },
            Err(e) => last = e,
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    /// Gerçek ağa çıkar; elle çalıştır: cargo test -- --ignored web
    #[test]
    #[ignore]
    fn web_search_and_download() {
        let r = super::search("Harley Quinn 3d print figure").unwrap();
        println!("kaynak {} — {} sonuç", r.source, r.hits.len());
        assert!(r.hits.len() >= 3);
        let h = &r.hits[0];
        let (bytes, ext, low) = super::download(&h.full, &h.thumb, &h.page).unwrap();
        println!("indirildi: {} bayt, {ext}, yalnızca küçük: {low}", bytes.len());
        assert!(bytes.len() > 1000);
    }
}
