//! Satış kayıtları. Figür silinse ya da klasör çıkarılsa da satış geçmişi kalır.
use crate::state::*;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone)]
pub struct Sale {
    /// Yeni kayıtta 0.
    #[serde(default)]
    pub id: i64,
    pub figure_id: Option<i64>,
    #[serde(default)]
    pub figure_name: String,
    pub qty: i64,
    /// Toplam satış tutarı (₺).
    pub price: f64,
    /// Toplam maliyet (₺): reçine, boya, kargo…
    pub cost: f64,
    #[serde(default)]
    pub customer: String,
    /// yyyy-aa-gg
    pub sold_at: String,
    #[serde(default)]
    pub note: String,
}

fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b.iter().enumerate().all(|(i, c)| if i == 4 || i == 7 { *c == b'-' } else { c.is_ascii_digit() })
}

fn all(db: &Connection) -> rusqlite::Result<Vec<Sale>> {
    db.prepare("SELECT id, figure_id, figure_name, qty, price, cost, customer, sold_at, note FROM sales ORDER BY sold_at DESC, id DESC")?
        .query_map([], |r| {
            Ok(Sale {
                id: r.get(0)?,
                figure_id: r.get(1)?,
                figure_name: r.get(2)?,
                qty: r.get(3)?,
                price: r.get(4)?,
                cost: r.get(5)?,
                customer: r.get(6)?,
                sold_at: r.get(7)?,
                note: r.get(8)?,
            })
        })?
        .collect()
}

fn save(db: &Connection, s: &Sale) -> Res<i64> {
    if s.qty < 1 {
        return Err("Adet en az 1 olmalı".into());
    }
    if !s.price.is_finite() || !s.cost.is_finite() || s.price < 0.0 || s.cost < 0.0 {
        return Err("Tutar ve maliyet sıfır ya da daha büyük olmalı".into());
    }
    if !valid_date(&s.sold_at) {
        return Err("Geçerli bir tarih gir".into());
    }
    if s.id == 0 {
        // Adı kayda da yaz: figür arşivden çıksa bile satış listesinde görünsün.
        let name: String = match s.figure_id {
            Some(f) => db.query_row("SELECT name FROM figures WHERE id=?", [f], |r| r.get(0)).map_err(|_| "Figür bulunamadı".to_string())?,
            None => s.figure_name.trim().to_string(),
        };
        db.execute(
            "INSERT INTO sales(figure_id, figure_name, qty, price, cost, customer, sold_at, note) VALUES(?,?,?,?,?,?,?,?)",
            params![s.figure_id, name, s.qty, s.price, s.cost, s.customer.trim(), s.sold_at, s.note.trim()],
        )
        .map_err(err)?;
        return Ok(db.last_insert_rowid());
    }
    let n = db
        .execute(
            "UPDATE sales SET qty=?, price=?, cost=?, customer=?, sold_at=?, note=? WHERE id=?",
            params![s.qty, s.price, s.cost, s.customer.trim(), s.sold_at, s.note.trim(), s.id],
        )
        .map_err(err)?;
    if n == 0 { Err("Satış kaydı bulunamadı".into()) } else { Ok(s.id) }
}

#[tauri::command]
pub fn list_sales(state: State<AppState>) -> Res<Vec<Sale>> {
    all(&state.db.lock().unwrap()).map_err(err)
}

#[tauri::command]
pub fn save_sale(state: State<AppState>, sale: Sale) -> Res<i64> {
    save(&state.db.lock().unwrap(), &sale)
}

#[tauri::command]
pub fn delete_sale(state: State<AppState>, id: i64) -> Res<()> {
    state.db.lock().unwrap().execute("DELETE FROM sales WHERE id=?", [id]).map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sale_survives_figure_removal() {
        let db = Connection::open_in_memory().unwrap();
        crate::db::migrate(&db).unwrap();
        db.execute_batch("INSERT INTO folders(id,path) VALUES(1,'/a'); INSERT INTO figures(id,folder_id,uid,rel,name) VALUES(7,1,'u','DC/Batman','Batman');").unwrap();
        let mut s = Sale { id: 0, figure_id: Some(7), figure_name: String::new(), qty: 2, price: 1500.0, cost: 400.0, customer: " Ali ".into(), sold_at: "2026-12-01".into(), note: String::new() };
        s.id = save(&db, &s).unwrap();
        db.execute("DELETE FROM folders WHERE id=1", []).unwrap();
        let l = all(&db).unwrap();
        assert_eq!((l.len(), l[0].figure_id, l[0].figure_name.as_str(), l[0].customer.as_str()), (1, None, "Batman", "Ali"));
        s.price = 1600.0;
        save(&db, &s).unwrap();
        assert_eq!(all(&db).unwrap()[0].price, 1600.0);
        s.qty = 0;
        assert!(save(&db, &s).is_err());
        s.qty = 1;
        s.sold_at = "dün".into();
        assert!(save(&db, &s).is_err());
    }
}
