// Figür detay paneli: görseller, durum, bilgiler, baskı hesabı, etiket/not, dosyalar; 3D görüntüleyici.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm } from "@tauri-apps/plugin-dialog";
import { $, $$, esc, fmtNum, fmtSize, imgSrc, STATUSES, STATUS, TYPE_LABEL, toast, trCompare } from "./util.js";
import { katAd, stlListesi, stlSec, olcuDurumu, malzeme, sigarMi } from "./rules.js";
import { loadFigure, Viewer } from "./viewer.js";
import { S, byId, call, reload, renderSidebar, renderGrid, updateCard, visible, toggleFav, openSettings, savePrint } from "./main.js";
import { openCover } from "./cover.js";

let current = null; // açık figürün kimliği
let detail = null; // get_figure sonucu
let mainImg = 0;
const calc = { id: null, parts: null, scale: 100, open: false };

export const detailId = () => current;

export async function openDetail(id) {
  current = id;
  detail = null;
  mainImg = 0;
  calc.id = null;
  calc.parts = null;
  calc.scale = 100;
  $("#detail").classList.remove("hidden");
  render();
  try {
    detail = await invoke("get_figure", { id });
  } catch {
    detail = { files: [], folder_images: [], path: "" };
  }
  if (current !== id) return;
  render();
  const f = byId(id);
  if (f?.ml != null && stlListesi(f, detail.files).length) measure(f); // daha önce ölçüldüyse önbellekten hemen gelir
}

export function closeDetail() {
  current = null;
  S.selected.clear();
  $$(".card.sel").forEach((c) => c.classList.remove("sel"));
  $("#detail").classList.add("hidden");
  $("#detail").innerHTML = "";
}

/** Liste yenilendiğinde paneli güncel veriyle yeniden çizer. */
export function refreshDetail() {
  if (S.selected.size > 1) return renderBulk();
  if (current == null) return;
  if (!byId(current)) return closeDetail();
  render();
}

function step(dir) {
  const ids = visible().map((f) => f.id);
  if (!ids.length) return;
  const i = ids.indexOf(current);
  const next = ids[(i + dir + ids.length) % ids.length];
  S.selected = new Set([next]);
  $$(".card").forEach((c) => c.classList.toggle("sel", Number(c.dataset.id) === next));
  document.querySelector(`.card[data-id="${next}"]`)?.scrollIntoView({ block: "nearest" });
  openDetail(next);
}

function statusButtons(cur) {
  return `<div class="steps">${STATUSES.map(
    (s) => `<button class="step ${cur === s.key ? "on" : ""}" style="--c:${s.color}" data-status="${s.key}">${s.label}</button>`
  ).join("")}</div>`;
}

function tagInput() {
  const all = [...new Set(S.figs.flatMap((f) => f.tags))].sort(trCompare);
  return `<input id="tag-input" list="tag-options" placeholder="Etiket yaz, Enter'a bas" autocomplete="off" />
    <datalist id="tag-options">${all.map((t) => `<option value="${esc(t)}">`).join("")}</datalist>`;
}

function renderBulk() {
  current = null;
  const n = S.selected.size;
  $("#detail").classList.remove("hidden");
  $("#detail").innerHTML = `
    <div class="d-head"><h2>${n} kayıt seçili</h2><button class="icon-btn" data-act="close" title="Kapat">×</button></div>
    <div class="d-body">
      <h4>Durumu değiştir</h4>${statusButtons(null)}
      <h4>Etiket ekle</h4>${tagInput()}
      <div class="actions"><button class="btn" data-act="fav-bulk">★ Favori yap / kaldır</button></div>
      <p class="muted small">⌘/Ctrl + tık ile seçime ekle, Shift + tık ile aralık seç.</p>
    </div>`;
}

function supportText(f) {
  if (f.destekli && f.desteksiz) return "İkisi de var";
  if (f.destekli) return "Destekli";
  if (f.desteksiz) return "Desteksiz";
  return "Belirsiz";
}

function render() {
  const f = byId(current);
  if (!f) return;
  const imgs = f.images;
  if (mainImg >= imgs.length) mainImg = 0;
  const s = STATUS[f.status];
  const hasStl = f.stl_count > 0;
  const where = [katAd(f.kategori), f.seri, f.is_tag].filter(Boolean).join(" / ");
  const folder = S.folders.find((x) => x.id === f.folder_id);
  const readOnly = folder && folder.reachable && !folder.writable;
  const content = Object.entries(f.types)
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${TYPE_LABEL[t] || t} ${n}`)
    .join(", ");

  $("#detail").innerHTML = `
    <div class="d-head">
      <button class="icon-btn" data-act="prev" title="Önceki (←)">‹</button>
      <button class="icon-btn" data-act="next" title="Sonraki (→)">›</button>
      <h2 title="${esc(f.name)}">${esc(f.name)}</h2>
      <button class="icon-btn star ${f.fav ? "on" : ""}" data-act="fav" title="Favori">★</button>
      <button class="icon-btn" data-act="close" title="Kapat (Esc)">×</button>
    </div>
    <div class="media">
      ${imgs.length ? `<img class="main-img" src="${esc(imgSrc(imgs[mainImg]))}" alt="" />` : `<div class="main-img ph"><small>${hasStl ? "Önizleme yok. “Önizleme çiz” ile oluştur." : "Görsel yok"}</small></div>`}
      ${imgs.length > 1 ? `<div class="strip">${imgs.map((p, i) => `<img src="${esc(imgSrc(p))}" data-img="${i}" class="${i === mainImg ? "on" : ""}" alt="" loading="lazy" />`).join("")}</div>` : ""}
    </div>
    <div class="d-body">
      <p class="where">${esc(where)}</p>
      ${f.missing ? `<p class="warn">Bu kayıt diskte bulunamadı (disk takılı değil ya da klasör taşınmış).</p>` : ""}
      <div class="actions wrap">
        <button class="btn" data-act="cover" ${f.missing ? "disabled" : ""}>Kapağı değiştir</button>
        <button class="btn" data-act="view3d" ${hasStl && !f.missing ? "" : "disabled"}>3D görüntüle</button>
        <button class="btn" data-act="preview" ${hasStl && !f.missing ? "" : "disabled"}>Önizleme çiz</button>
        <button class="btn" data-act="reveal" ${f.missing ? "disabled" : ""}>${navigator.platform.startsWith("Mac") ? "Finder'da aç" : "Klasörü aç"}</button>
        <button class="btn danger" data-act="delete" ${f.missing || readOnly ? "disabled" : ""} title="${readOnly ? "Disk salt okunur" : "Çöp Sepeti'ne taşı"}">Sil</button>
      </div>
      ${readOnly ? `<p class="note small">Bu disk salt okunur bağlı (macOS NTFS diskleri yalnızca okuyabilir); silme ve yerleştirme yapılamaz. Windows'ta, NTFS yazma sürücüsüyle ya da exFAT biçimli bir diskte çalışır.</p>` : ""}

      <h4>Durum <span class="muted small">${f.status_at ? "· " + esc(f.status_at) : ""}</span></h4>
      ${statusButtons(f.status)}
      <details class="log"><summary>Geçmiş</summary><ul id="log-list"><li class="muted">Yükleniyor…</li></ul></details>

      <dl class="facts">
        <div><dt>Toplam boyut</dt><dd>${fmtSize(f.size)}</dd></div>
        <div><dt>Dosya</dt><dd>${fmtNum(f.file_count)}</dd></div>
        <div><dt>Destek</dt><dd>${supportText(f)}</dd></div>
        <div><dt>İçerik</dt><dd>${esc(content || "—")}</dd></div>
      </dl>

      <h4>Baskı hesabı</h4>
      <div id="calc">${calcHtml(f)}</div>

      <h4>Etiketler</h4>
      <div class="chips-row">${f.tags.map((t) => `<span class="chip">${esc(t)}<button data-untag="${esc(t)}">×</button></span>`).join("")}</div>
      ${tagInput()}

      <h4>Not</h4>
      <textarea id="notes" rows="3" placeholder="Filament/reçine, renk, fiyat, müşteri…">${esc(f.notes)}</textarea>

      <h4>Konum</h4>
      <div class="loc"><code>${esc(detail?.path || f.rel)}</code><button class="btn small" data-act="copy">Kopyala</button></div>

      <h4>Dosyalar <span class="muted small">${fmtNum(f.file_count)}</span></h4>
      <div id="files">${detail ? filesHtml(f) : '<p class="muted">Yükleniyor…</p>'}</div>
    </div>`;

  invoke("status_log", { id: f.id }).then((log) => {
    const ul = document.getElementById("log-list");
    if (!ul || current !== f.id) return;
    ul.innerHTML = log.length
      ? log.map((l) => `<li><span class="dot" style="background:${STATUS[l.status]?.color}"></span>${STATUS[l.status]?.label ?? l.status} <span class="muted">${esc(l.at)}</span></li>`).join("")
      : `<li class="muted">Henüz durum değişikliği yok.</li>`;
  });
}

function filesHtml(f) {
  if (f.tek) return `<ul class="files"><li data-file=""><span>${esc(f.rel.split("/").pop())}</span><span class="muted">${fmtSize(f.size)}</span></li></ul>`;
  const groups = new Map();
  for (const [p, b] of detail.files) {
    const k = p.includes("/") ? p.split("/")[0] : "";
    groups.set(k, (groups.get(k) || []).concat([[p, b]]));
  }
  const keys = [...groups.keys()].sort((a, b) => (!a ? -1 : !b ? 1 : trCompare(a, b)));
  return keys
    .map((k) => {
      const list = groups.get(k);
      const total = list.reduce((t, x) => t + x[1], 0);
      const items = list
        .slice(0, 400)
        .map(([p, b]) => `<li data-file="${esc(p)}" title="${esc(p)}"><span>${esc(k ? p.slice(k.length + 1) : p)}</span><span class="muted">${fmtSize(b)}</span></li>`)
        .join("");
      const more = list.length > 400 ? `<li class="muted">… ${list.length - 400} dosya daha</li>` : "";
      if (!k) return `<ul class="files">${items}${more}</ul>`;
      return `<details ${keys.length === 1 || list.length <= 6 ? "open" : ""}><summary>${esc(k)} <span class="muted">${list.length} dosya, ${fmtSize(total)}</span></summary><ul class="files">${items}${more}</ul></details>`;
    })
    .join("");
}

// ---------------- Baskı hesabı ----------------

function calcHtml(f) {
  if (!f.stl_count) return `<p class="muted">Ölçmek için STL gerekiyor${f.types.arsiv ? " (arşiv dosyaları açılmadan ölçülemez)" : ""}. Lychee/Chitubox dosyaları ölçülemez.</p>`;
  if (calc.id !== f.id || !calc.parts) {
    const total = f.stl_size;
    return `<button class="btn" data-act="measure">Reçine, boy ve maliyeti hesapla</button>
      <p class="muted small">STL dosyaları (${fmtSize(total)}) okunup ölçülür${total > 800 * 1048576 ? "; büyük modellerde bir iki dakika sürebilir" : ""}. Sonuç saklanır.</p>`;
  }
  if (calc.parts === "loading") return `<p class="muted" id="calc-progress">Ölçülüyor…</p>`;
  if (!calc.parts.length) return `<p class="muted">STL dosyaları okunamadı ya da boş.</p>`;
  const a = S.print,
    o = calc.scale / 100;
  const parts = selectedParts(f);
  const d = olcuDurumu(parts);
  const net = parts.reduce((t, p) => t + malzeme(p, o, a), 0) / 1000;
  const ml = d ? net * (1 + a.destek / 100) : 0;
  const full = d ? d.ml * o * o * o * (1 + a.destek / 100) : 0;
  const gram = ml * a.yogunluk,
    tl = (gram / 1000) * a.fiyat;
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
  const def = () => (f.tek ? calc.parts.map((p) => p.inner) : stlSec(stlListesi(f, detail?.files)).map((x) => x.yol));
  const set = new Set(Array.isArray(f.part_sel) ? f.part_sel : def());
  return calc.parts.filter((p) => set.has(p.inner));
}

async function measure(f) {
  calc.id = f.id;
  calc.parts = "loading";
  rerenderCalc(f);
  const inners = stlListesi(f, detail?.files).map((x) => x.yol);
  try {
    const parts = await invoke("measure", { id: f.id, inners });
    if (current !== f.id) return;
    calc.parts = parts.filter((p) => p.triangles > 0);
  } catch (e) {
    if (current !== f.id) return;
    calc.parts = [];
    toast(`Ölçülemedi: ${e}`, "error");
  }
  saveOlcu(f);
  rerenderCalc(f);
}

listen("measure-progress", (e) => {
  const { id, done, total } = e.payload;
  const el = document.getElementById("calc-progress");
  if (el && id === current && total > 1) el.textContent = `Ölçülüyor ${done}/${total}…`;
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
  updateCard(f);
}

function rerenderCalc(f) {
  const el = document.getElementById("calc");
  if (el && current === f.id) el.innerHTML = calcHtml(f);
}

// ---------------- 3D görüntüleyici ----------------

let viewer = null;
let viewerFig = null;

async function open3d(f) {
  const ov = $("#viewer");
  ov.hidden = false;
  $("#v-title").textContent = f.name;
  $("#v-msg").textContent = "Yükleniyor…";
  viewerFig = f.id;
  if (!viewer) viewer = new Viewer($("#v-canvas"));
  try {
    const files = detail?.files || (await invoke("get_figure", { id: f.id })).files;
    const geo = await loadFigure(f, files, { durum: (t) => ($("#v-msg").textContent = t), iptal: () => viewerFig !== f.id });
    if (!geo || viewerFig !== f.id) return;
    viewer.show(geo);
    const u = geo.userData;
    $("#v-msg").textContent = `${u.parca} parça${u.seyreltme > 1 ? `, görüntü için seyreltildi (1/${u.seyreltme})` : ""}`;
  } catch (e) {
    $("#v-msg").textContent = String(e.message || e);
  }
}

function close3d() {
  $("#viewer").hidden = true;
  viewerFig = null;
  viewer?.dispose();
  viewer = null;
}

$("#v-close").addEventListener("click", close3d);
$("#v-axis").addEventListener("click", () => {
  if (!viewer?.geo) return;
  viewer.setAxis({ z: "y", y: "x", x: "z" }[viewer.axis] || "z");
});
$("#v-save").addEventListener("click", async () => {
  if (!viewer?.geo || viewerFig == null) return;
  const path = await call("save_preview", { id: viewerFig, dataUrl: viewer.snapshot() });
  const f = byId(viewerFig);
  if (f) {
    f.has_preview = true;
    f.images = [path, ...f.images.filter((i) => !i.includes("/thumbs/" + f.id + ".png"))];
    if (f.cover) f.images.splice(1, 0, f.images.shift()); // kullanıcının kapağı önde kalsın
    updateCard(f);
    if (current === f.id) render();
  }
  toast("Önizleme kaydedildi");
});

// ---------------- Silme ----------------

async function deleteFigure(f) {
  const bin = navigator.platform.startsWith("Mac") ? "Çöp Sepeti'ne" : "Geri Dönüşüm Kutusu'na";
  const what = f.tek ? "dosya" : `klasör (${fmtNum(f.file_count)} dosya)`;
  const ok = await confirm(
    `“${f.name}” silinsin mi?\n\n${detail?.path || f.rel}\n${what}, ${fmtSize(f.size)}\n\n${bin} taşınır; oradan geri alabilirsin.${navigator.platform.startsWith("Mac") ? "" : " (Çıkarılabilir USB belleklerde Windows dosyayı kalıcı silebilir.)"} Bu kaydın durum, not, etiket ve kapak bilgileri arşivden kaldırılır.`,
    { title: "Figürü sil", kind: "warning", okLabel: "Sil", cancelLabel: "Vazgeç" }
  );
  if (!ok) return;
  try {
    await invoke("delete_figure", { id: f.id });
  } catch (e) {
    toast(String(e), "error");
    return reload();
  }
  const ids = visible().map((x) => x.id);
  const next = ids[ids.indexOf(f.id) + 1] ?? ids[ids.indexOf(f.id) - 1];
  closeDetail();
  await reload();
  toast(`“${f.name}” ${bin} taşındı`);
  if (next != null && byId(next)) {
    S.selected = new Set([next]);
    openDetail(next);
  }
}

// ---------------- Olaylar ----------------

const panel = $("#detail");

panel.addEventListener("click", async (e) => {
  const t = e.target;
  const act = t.closest("[data-act]")?.dataset.act;
  const ids = current != null ? [current] : [...S.selected];
  const f = byId(current);

  if (act) e.preventDefault();
  switch (act) {
    case "close":
      return closeDetail();
    case "prev":
      return step(-1);
    case "next":
      return step(1);
    case "fav":
    case "fav-bulk":
      return toggleFav(ids);
    case "cover":
      return openCover(f, detail);
    case "view3d":
      return open3d(f);
    case "preview":
      return open3d(f);
    case "reveal":
      return call("reveal_file", { id: f.id, inner: "" });
    case "delete":
      return deleteFigure(f);
    case "copy":
      await navigator.clipboard.writeText(detail?.path || f.rel);
      return toast("Konum kopyalandı");
    case "measure":
      return measure(f);
    case "settings":
      return openSettings(() => rerenderCalc(f));
  }

  const img = t.closest("[data-img]");
  if (img) {
    mainImg = Number(img.dataset.img);
    return render();
  }
  const st = t.closest("[data-status]");
  if (st) {
    await call("set_status", { ids, status: st.dataset.status });
    return reload();
  }
  const un = t.closest("[data-untag]");
  if (un) {
    await call("remove_tag", { id: current, name: un.dataset.untag });
    return reload();
  }
  const file = t.closest("[data-file]");
  if (file && f) return call("reveal_file", { id: f.id, inner: file.dataset.file });

  // baskı hesabı
  const sc = t.closest("[data-scale]");
  if (sc) {
    calc.scale = Number(sc.dataset.scale);
    return rerenderCalc(f);
  }
  const inf = t.closest("[data-infill]");
  if (inf) {
    await savePrint({ doluluk: Number(inf.dataset.infill) });
    return rerenderCalc(f);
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
  }
});

panel.addEventListener("change", async (e) => {
  const f = byId(current);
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
    const v = $$("[data-part]", panel).filter((x) => x.checked).map((x) => x.dataset.part);
    await call("set_part_sel", { id: f.id, sel: v });
    f.part_sel = v;
    rerenderCalc(f);
    saveOlcu(f);
  }
});

panel.addEventListener("toggle", (e) => {
  if (e.target.id === "c-parts") calc.open = e.target.open;
}, true);

panel.addEventListener("keydown", async (e) => {
  if (e.target.id === "tag-input" && e.key === "Enter") {
    const name = e.target.value.trim();
    if (!name) return;
    await call("add_tag", { ids: current != null ? [current] : [...S.selected], name });
    await reload();
    document.getElementById("tag-input")?.focus();
  }
});

panel.addEventListener(
  "blur",
  async (e) => {
    if (e.target.id !== "notes") return;
    const f = byId(current);
    if (!f || f.notes === e.target.value) return;
    f.notes = e.target.value;
    await call("set_notes", { id: f.id, notes: f.notes });
  },
  true
);

document.addEventListener("keydown", (e) => {
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
  if (!$("#viewer").hidden) {
    if (e.key === "Escape") close3d();
    return;
  }
  if (current == null || document.querySelector("dialog[open]") || !$("#cover").hidden) return;
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
});

export { renderSidebar, renderGrid };
