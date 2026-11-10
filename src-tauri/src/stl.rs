// STL ölçümü: hacim (mm³), yüzey alanı (mm²), sınır kutusu ve üçgen sayısı.
// Hacim işaretli dörtyüzlüler toplamıdır: |Σ a·(b×c)| / 6.
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Measure {
    pub volume: f64,
    pub area: f64,
    pub min: [f64; 3],
    pub max: [f64; 3],
    pub triangles: i64,
}

struct Acc {
    vol: f64,
    area: f64,
    min: [f64; 3],
    max: [f64; 3],
    n: i64,
}

impl Acc {
    fn new() -> Self {
        Acc { vol: 0.0, area: 0.0, min: [f64::MAX; 3], max: [f64::MIN; 3], n: 0 }
    }
    fn tri(&mut self, a: [f64; 3], b: [f64; 3], c: [f64; 3]) {
        if !(a.iter().chain(&b).chain(&c)).all(|v| v.is_finite()) {
            return;
        }
        self.n += 1;
        for p in [a, b, c] {
            for i in 0..3 {
                self.min[i] = self.min[i].min(p[i]);
                self.max[i] = self.max[i].max(p[i]);
            }
        }
        let cross = |u: [f64; 3], w: [f64; 3]| [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
        let bc = cross(b, c);
        self.vol += a[0] * bc[0] + a[1] * bc[1] + a[2] * bc[2];
        let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let x = cross(u, w);
        self.area += 0.5 * (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]).sqrt();
    }
    fn done(self) -> Measure {
        let ok = self.n > 0;
        Measure {
            volume: (self.vol / 6.0).abs(),
            area: self.area,
            min: if ok { self.min } else { [0.0; 3] },
            max: if ok { self.max } else { [0.0; 3] },
            triangles: self.n,
        }
    }
}

pub fn measure(path: &Path) -> io::Result<Measure> {
    let data = fs::read(path)?;
    let mut acc = Acc::new();
    let n = if data.len() >= 84 { u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize } else { 0 };
    let binary = data.len() >= 84 && 84 + n * 50 == data.len();
    let ascii = !binary && String::from_utf8_lossy(&data[..data.len().min(512)]).trim_start().starts_with("solid");
    if ascii {
        let text = String::from_utf8_lossy(&data);
        let mut it = text.split_whitespace();
        let mut v: Vec<[f64; 3]> = Vec::with_capacity(3);
        while let Some(tok) = it.next() {
            if tok == "vertex" {
                let mut p = [0f64; 3];
                for c in p.iter_mut() {
                    *c = it.next().and_then(|s| s.parse().ok()).unwrap_or(f64::NAN);
                }
                v.push(p);
                if v.len() == 3 {
                    acc.tri(v[0], v[1], v[2]);
                    v.clear();
                }
            } else if tok == "endloop" {
                v.clear();
            }
        }
    } else if data.len() >= 84 {
        let n = n.min((data.len() - 84) / 50);
        let f = |o: usize| f32::from_le_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]]) as f64;
        for t in 0..n {
            let b = 84 + t * 50 + 12;
            let p = |k: usize| [f(b + k * 12), f(b + k * 12 + 4), f(b + k * 12 + 8)];
            acc.tri(p(0), p(1), p(2));
        }
    } else {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "geçersiz STL"));
    }
    Ok(acc.done())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cube_volume() {
        // 10 mm'lik küp, ASCII.
        let s = 10.0;
        let v = [[0., 0., 0.], [s, 0., 0.], [s, s, 0.], [0., s, 0.], [0., 0., s], [s, 0., s], [s, s, s], [0., s, s]];
        let f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
        let mut txt = String::from("solid k\n");
        for t in f {
            txt.push_str("facet normal 0 0 0\nouter loop\n");
            for i in t {
                txt.push_str(&format!("vertex {} {} {}\n", v[i][0], v[i][1], v[i][2]));
            }
            txt.push_str("endloop\nendfacet\n");
        }
        let dir = std::env::temp_dir().join("stl-arsiv-test-cube.stl");
        fs::write(&dir, txt).unwrap();
        let m = measure(&dir).unwrap();
        assert!((m.volume - 1000.0).abs() < 1e-6);
        assert!((m.area - 600.0).abs() < 1e-6);
        assert_eq!(m.triangles, 12);
    }
}
