// Detay panelindeki baskı hesabı: STL ölçümü, parça seçimi, reçine ve maliyet.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { $$, esc, fmtNum, fmtSize, toast, trCompare } from "./util.js";
import { malzeme, olcuDurumu, sigarMi, stlListesi, stlSec } from "./rules.js";
import { S, call, emit, online, savePrint } from "./state.js";

const calc = { id: null, files: null, parts: null, scale: 100, open: false };

/** Panel başka figüre geçince hesabı sıfırlar; dosya listesi gelince `files` ile yeniden çağrılır. */
export function startCalc(f, files = null) {
  Object.assign(calc, { id: f.id, files, parts: null, scale: 100 });
  if (files && f.ml != null && online(f) && stlListesi(f, files).length) measure(f); // önbellekten hemen gelir
}

function totals(parts, o, a) {
  const d = olcuDurumu(parts);
  const ml = d ? (parts.reduce((t, p) => t + malzeme(p, o, a), 0) / 1000) * (1 + a.destek / 100) : 0;
  const full = d ? d.ml * o * o * o * (1 + a.destek / 100) : 0;
  const gram = ml * a.yogunluk;
  return { d, ml, full, gram, tl: (gram / 1000) * a.fiyat };
}

/** Bir adet baskının tahmini reçine maliyeti (₺); figür hiç ölçülmediyse null. */
export function estimateCost(f) {
  if (calc.id === f.id && Array.isArray(calc.parts) && calc.parts.length) return totals(selectedParts(f), calc.scale / 100, S.print).tl;
  return f.ml == null ? null : ((f.ml * (1 + S.print.destek / 100) * S.print.yogunluk) / 1000) * S.print.fiyat;
}

export function calcHtml(f) {
  if (!f.stl_count) return `<p class="muted">Ölçmek için STL gerekiyor${f.types.arsiv ? " (arşiv dosyaları açılmadan ölçülemez)" : ""}. Lychee/Chitubox dosyaları ölçülemez.</p>`;
  if (!calc.parts) {
    const total = f.stl_size;
    return `<button class="btn" data-act="measure" ${online(f) ? "" : "disabled"}>Reçine, boy ve maliyeti hesapla</button>
      <p class="muted small">STL dosyaları (${fmtSize(total)}) okunup ölçülür${total > 800 * 1048576 ? "; büyük modellerde bir iki dakika sürebilir" : ""}. Sonuç saklanır.</p>`;
  }
  if (calc.parts === "loading") return `<p class="muted" id="calc-progress">Ölçülüyor…</p>`;
  if (!calc.parts.length) return `<p class="muted">STL dosyaları okunamadı ya da boş.</p>`;
  const a = S.print,
    o = calc.scale / 100;
  const parts = selectedParts(f);
  const { d, ml, full, gram, tl } = totals(parts, o, a);
  const misfit = parts.filter((p) => !sigarMi(p, o, a));
  const longest = parts.reduce((m, p) => Math.max(m, ...[0, 1, 2].map((i) => p.max[i] - p.min[i])), 0) * o;
  const sel = new Set(parts.map((p) => p.inner));
  const all = calc.parts.slice().sort((x, y) => trCompare(x.inner, y.inner));
  return `
    <div class="opts"><label>Ölçek</label><input id="c-scale" type="number" min="5" max="500" step="5" value="${calc.scale}"><span>%</span>
      ${[50, 75, 100, 125, 150].map((v) => `<button class="mini ${calc.scale === v ? "on" : ""}" data-scale="${v}">%${v}</button>`).join("")}</div>
    <div class="opts"><label>Doluluk</label><input id="c-infill" type="number" min="0" max="100" step="5" value="${a.doluluk}"><span>%</span>
      ${[[0, "İçi boş"], [20, "%20"], [50, "%50"], [100, "Dolu"]].map(([v, t]) => `<button class="mini ${a.doluluk === v ? "on" : ""}" data-infill="${v}">${t}</button>`).join("")}
      ${a.doluluk < 100 ? `<label>Duvar</label><input id="c-wall" type="number" min="0.2" max="20" step="0.5" value="${a.duvar}" style="width:60px"><span>mm</span>` : ""}</div>
    ${
      d
        ? `<dl class="facts">
      <div><dt>Boy</dt><dd>${fmtNum((d.boy * o) / 10, 1)} cm</dd></div>
      <div><dt>En × derinlik</dt><dd>${fmtNum((d.en * o) / 10, 1)} × ${fmtNum((d.derin * o) / 10, 1)} cm</dd></div>
      <div><dt>Reçine</dt><dd>${fmtNum(ml)} ml${a.doluluk < 100 && full > ml + 0.5 ? `<small> (dolu: ${fmtNum(full)} ml)</small>` : ""}</dd></div>
      <div><dt>Ağırlık</dt><dd>${fmtNum(gram)} g</dd></div>
      <div><dt>Tahmini maliyet</dt><dd>${fmtNum(tl, tl < 100 ? 1 : 0)} ₺</dd></div>
      <div><dt>Seçili parça</dt><dd>${parts.length} / ${calc.parts.length}</dd></div>
    </dl>
    <p class="${misfit.length ? "warn" : "note"}">${
      misfit.length
        ? `${misfit.length} parça ${esc(a.yazici)} tablasına sığmıyor (en uzun parça ${fmtNum(longest / 10, 1)} cm). Ölçeği küçült ya da parçayı böl.`
        : `Tüm parçalar ${esc(a.yazici)} tablasına sığıyor; en uzun parça ${fmtNum(longest / 10, 1)} cm.`
    }${a.doluluk < 100 ? " İçi dolu olmayan baskıda reçine boşalsın diye delik açmayı unutma." : ""}${a.ayarlandi ? "" : ' <a href="#" data-act="settings">Reçine fiyatını ve yazıcını ayarla</a>.'}</p>`
        : `<p class="note">Hesap için en az bir parça seç.</p>`
    }
    <details id="c-parts" ${calc.open ? "open" : ""}><summary>Hangi parçalar sayılsın? (${parts.length} seçili)</summary>
      <p class="muted small">Destekli kopyalar ve aynı parçanın alternatifleri çift sayılmasın diye başta desteksiz ana set seçilir.</p>
      <div class="links"><a href="#" data-sel="default">Önerilen seçim</a><a href="#" data-sel="all">Hepsi</a><a href="#" data-sel="none">Hiçbiri</a></div>
      <table class="parts"><tbody>${all
        .map((p) => {
          const fits = sigarMi(p, o, a);
          const long = Math.max(...[0, 1, 2].map((i) => p.max[i] - p.min[i])) * o;
          return `<tr><td><input type="checkbox" data-part="${esc(p.inner)}" ${sel.has(p.inner) ? "checked" : ""}></td><td class="n">${esc(p.inner || f.rel.split("/").pop())}</td><td class="r">${fmtNum(malzeme(p, o, a) / 1000, 1)} ml</td><td class="r ${fits ? "" : "bad"}">${fmtNum(long)} mm${fits ? "" : ", sığmaz"}</td></tr>`;
        })
        .join("")}</tbody></table>
    </details>`;
}

function selectedParts(f) {
  const def = () => (f.tek ? calc.parts.map((p) => p.inner) : stlSec(stlListesi(f, calc.files)).map((x) => x.yol));
  const set = new Set(Array.isArray(f.part_sel) ? f.part_sel : def());
  return calc.parts.filter((p) => set.has(p.inner));
}

export async function measure(f) {
  calc.parts = "loading";
  rerenderCalc(f);
  const inners = stlListesi(f, calc.files).map((x) => x.yol);
  try {
    const parts = await invoke("measure", { id: f.id, inners });
    if (calc.id !== f.id) return;
    calc.parts = parts.filter((p) => p.triangles > 0);
  } catch (e) {
    if (calc.id !== f.id) return;
    calc.parts = [];
    toast(`Ölçülemedi: ${e}`, "error");
  }
  saveOlcu(f);
  rerenderCalc(f);
}

listen("measure-progress", (e) => {
  const { id, done, total } = e.payload;
  const el = document.getElementById("calc-progress");
  if (el && id === calc.id && total > 1) el.textContent = `Ölçülüyor ${done}/${total}…`;
});

/** %100 ölçekteki hacim ve boyu karta yazar. */
async function saveOlcu(f) {
  if (!Array.isArray(calc.parts) || !calc.parts.length) return;
  const d = olcuDurumu(selectedParts(f));
  const ml = d ? Math.round(d.ml * 10) / 10 : null,
    h = d ? Math.round(d.boy) : null;
  if (f.ml === ml && f.h === h) return;
  await invoke("set_olcu", { id: f.id, ml, h });
  f.ml = ml;
  f.h = h;
  emit("card", f);
}

export function rerenderCalc(f) {
  const el = document.getElementById("calc");
  if (el && calc.id === f.id) el.innerHTML = calcHtml(f);
}

/** Hesap bölümündeki tıklamalar; işlendiyse true. */
export async function calcClick(e, f) {
  const t = e.target;
  const sc = t.closest("[data-scale]");
  if (sc) {
    calc.scale = Number(sc.dataset.scale);
    rerenderCalc(f);
    return true;
  }
  const inf = t.closest("[data-infill]");
  if (inf) {
    await savePrint({ doluluk: Number(inf.dataset.infill) });
    rerenderCalc(f);
    return true;
  }
  const sel = t.closest("[data-sel]");
  if (sel) {
    e.preventDefault();
    const k = sel.dataset.sel;
    const v = k === "default" ? null : k === "all" ? calc.parts.map((p) => p.inner) : [];
    await call("set_part_sel", { id: f.id, sel: v });
    f.part_sel = v;
    rerenderCalc(f);
    saveOlcu(f);
    return true;
  }
  return false;
}

export async function calcChange(e, f) {
  const t = e.target;
  if (t.id === "c-scale") {
    calc.scale = Math.max(5, Math.min(500, +t.value || 100));
    return rerenderCalc(f);
  }
  if (t.id === "c-infill") {
    await savePrint({ doluluk: Math.max(0, Math.min(100, isNaN(+t.value) ? 100 : +t.value)) });
    return rerenderCalc(f);
  }
  if (t.id === "c-wall") {
    await savePrint({ duvar: Math.max(0.2, Math.min(20, +t.value || 2)) });
    return rerenderCalc(f);
  }
  if (t.dataset.part != null) {
    const v = $$("[data-part]", document.getElementById("calc")).filter((x) => x.checked).map((x) => x.dataset.part);
    await call("set_part_sel", { id: f.id, sel: v });
    f.part_sel = v;
    rerenderCalc(f);
    saveOlcu(f);
  }
}

document.addEventListener(
  "toggle",
  (e) => {
    if (e.target.id === "c-parts") calc.open = e.target.open;
  },
  true
);
