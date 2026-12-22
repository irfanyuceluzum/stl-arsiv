import test from "node:test";
import assert from "node:assert/strict";
import { ayarlar, gelenOner, katSira, malzeme, olcuDurumu, sigarMi, stlSec } from "../src/rules.js";

const p = (yol, boyut) => ({ yol, ad: yol, boyut });

test("desteksiz ana parçalar seçilir, sürüm klasörleri sayılmaz", () => {
  const s = stlSec([p("kafa.stl", 10), p("presupported/kafa.stl", 20), p("base/taban.stl", 5), p("bust/bust.stl", 9)]);
  assert.deepEqual(s.map((x) => x.yol), ["kafa.stl", "base/taban.stl"]);
});

test("birleşik model varsa parçalar ayrıca sayılmaz", () => {
  assert.deepEqual(stlSec([p("full.stl", 100), p("kol.stl", 10)]).map((x) => x.yol), ["full.stl"]);
});

test("doluluk malzemeyi kabuk ve içe böler", () => {
  const kup = { volume: 1000, area: 600, min: [0, 0, 0], max: [10, 10, 10] };
  assert.equal(malzeme(kup, 1, ayarlar({ doluluk: 100 })), 1000);
  assert.equal(malzeme(kup, 1, ayarlar({ doluluk: 0, duvar: 1 })), 600);
  assert.equal(malzeme(kup, 2, ayarlar({ doluluk: 100 })), 8000);
  assert.equal(olcuDurumu([kup]).boy, 10);
  assert.ok(sigarMi(kup, 12, ayarlar()));
  assert.ok(!sigarMi(kup, 13, ayarlar()));
});

test("gelen kutusu önerisi", () => {
  const figs = [{ name: "God of War - Kratos", seri: "", kategori: "Oyunlar", rel: "Oyunlar/God of War - Kratos", folder_id: 3 }];
  const o = gelenOner({ name: "Kratos_v2.zip", folder: false }, figs);
  assert.equal(o.raf, "Oyunlar");
  assert.equal(o.folderId, 3);
  assert.equal(gelenOner({ name: "naruto.stl" }, []).raf, "Anime");
});

test("3MF önerisi arşivdeki gerçek rafa gider", () => {
  const f = (kategori) => ({ name: "x", seri: "", kategori, tek: true, types: { "3mf": 1 }, rel: "", folder_id: 1 });
  const d = { name: "cat.3mf", folder: false };
  assert.equal(gelenOner(d, [f("DC"), f("Home Decore"), f("Home Decore")]).raf, "Home Decore");
  assert.equal(gelenOner(d, []).raf, "Ev-Dekor ve Karışık");
});

test("raf sırası", () => {
  assert.deepEqual(["Zorunlu", "Anime", "DC"].sort(katSira), ["DC", "Anime", "Zorunlu"]);
});
