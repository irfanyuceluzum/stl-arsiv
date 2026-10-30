// STL dosyalarından üçgen sayısı ve boyut (bounding box) bilgisini çıkarır.
use std::{fs, io, path::Path};

pub struct Stats {
    pub triangles: i64,
    pub dx: f64,
    pub dy: f64,
    pub dz: f64,
}

struct Bounds {
    min: [f32; 3],
    max: [f32; 3],
}

impl Bounds {
    fn new() -> Self {
        Bounds { min: [f32::MAX; 3], max: [f32::MIN; 3] }
    }
    fn add(&mut self, v: [f32; 3]) {
        for i in 0..3 {
            if v[i].is_finite() {
                self.min[i] = self.min[i].min(v[i]);
                self.max[i] = self.max[i].max(v[i]);
            }
        }
    }
    fn size(&self, i: usize) -> f64 {
        if self.max[i] >= self.min[i] { (self.max[i] - self.min[i]) as f64 } else { 0.0 }
    }
}

pub fn analyze(path: &Path) -> io::Result<Stats> {
    let data = fs::read(path)?;
    if data.len() >= 84 {
        let n = u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize;
        if 84 + n * 50 == data.len() {
            return Ok(binary(&data[84..], n));
        }
    }
    let head = String::from_utf8_lossy(&data[..data.len().min(512)]);
    if head.trim_start().starts_with("solid") {
        return Ok(ascii(&data));
    }
    if data.len() >= 84 {
        let n = u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize;
        return Ok(binary(&data[84..], n.min((data.len() - 84) / 50)));
    }
    Err(io::Error::new(io::ErrorKind::InvalidData, "geçersiz STL"))
}

fn binary(body: &[u8], n: usize) -> Stats {
    let mut b = Bounds::new();
    let f = |o: usize| f32::from_le_bytes([body[o], body[o + 1], body[o + 2], body[o + 3]]);
    for t in 0..n {
        let base = t * 50 + 12; // normal vektörünü atla
        for v in 0..3 {
            let o = base + v * 12;
            b.add([f(o), f(o + 4), f(o + 8)]);
        }
    }
    stats(&b, n as i64)
}

fn ascii(data: &[u8]) -> Stats {
    let text = String::from_utf8_lossy(data);
    let mut b = Bounds::new();
    let mut tris = 0i64;
    let mut it = text.split_whitespace();
    while let Some(tok) = it.next() {
        match tok {
            "facet" => tris += 1,
            "vertex" => {
                let mut v = [0f32; 3];
                for c in v.iter_mut() {
                    *c = it.next().and_then(|s| s.parse().ok()).unwrap_or(f32::NAN);
                }
                b.add(v);
            }
            _ => {}
        }
    }
    stats(&b, tris)
}

fn stats(b: &Bounds, triangles: i64) -> Stats {
    Stats { triangles, dx: b.size(0), dy: b.size(1), dz: b.size(2) }
}
