// STL dosyasının yalnızca başlığına bakarak üçgen sayısını bulur.
// Boyutlar (bounding box) arayüzde, dosya küçük resim için okunurken hesaplanır.
use std::{fs::File, io::Read, path::Path};

/// Binary STL'de üçgen sayısı başlıkta yazar (84 bayt). ASCII ya da bozuk dosyada 0 döner.
pub fn header_triangles(path: &Path, size: u64) -> i64 {
    let mut head = [0u8; 84];
    let Ok(mut f) = File::open(path) else { return 0 };
    if f.read_exact(&mut head).is_err() {
        return 0;
    }
    let n = u32::from_le_bytes([head[80], head[81], head[82], head[83]]) as u64;
    if 84 + n * 50 == size { n as i64 } else { 0 }
}
