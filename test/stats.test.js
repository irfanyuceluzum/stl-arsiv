import test from "node:test";
import assert from "node:assert/strict";
import { niceMax, shelves, yearStats, years } from "../src/stats-data.js";
import { fmtTl } from "../src/util.js";

const sale = (sold_at, price, cost, qty = 1, figure_id = 1, figure_name = "Batman") => ({ sold_at, price, cost, qty, figure_id, figure_name });

test("yıl toplamı, aylar ve en çok satanlar", () => {
  const s = [sale("2026-01-31", 1000, 300), sale("2026-12-01", 500, 600, 2), sale("2026-12-05", 2000, 0, 1, null, "Silinen"), sale("2025-12-31", 9999, 0)];
  const r = yearStats(s, "2026");
  assert.deepEqual(r.total, { qty: 4, price: 3500, cost: 900, profit: 2600 });
  assert.equal(r.months[0].price, 1000);
  assert.equal(r.months[11].profit, 1900);
  assert.deepEqual(r.top.map((t) => t.name), ["Silinen", "Batman"]);
  assert.deepEqual(years(s, 2027), ["2027", "2026", "2025"]);
});

test("eksen sınırı ve para biçimi", () => {
  assert.deepEqual([0, 7, 1100, 5000].map(niceMax), [100, 10, 2000, 5000]);
  assert.equal(fmtTl(1250), "1.250 ₺");
  assert.equal(fmtTl(-12.5), "−12,50 ₺");
});

test("raf boyutları kayıp kayıtları saymaz", () => {
  assert.deepEqual(shelves([{ kategori: "DC", size: 5 }, { kategori: "DC", size: 5, missing: true }, { kategori: "Anime", size: 9 }]).map((x) => [x.name, x.size]), [["Anime", 9], ["DC", 5]]);
});
