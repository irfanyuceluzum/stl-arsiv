import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save, confirm, message } from "@tauri-apps/plugin-dialog";
import { $, $$, esc, trLower, trCompare, fmtNum, fmtSize, imgSrc, STATUSES, STATUS, TYPE_LABEL, toast, debounce } from "./util.js";
import { PARCA_KAT, katAd, katSira, basHarf, stlListesi, YAZICILAR, ayarlar } from "./rules.js";
import { loadFigure, renderPreview } from "./viewer.js";
import { openDetail, closeDetail, refreshDetail, detailId } from "./detail.js";
import { openInbox, refreshInboxCount } from "./inbox.js";

// ---------------- Durum ----------------

export const S = {
  figs: [],
  folders: [],
  shelf: "tum",
  filters: new Set(),
  q: "",
  fileHits: null, // dosya adlarında arama sonucu (figür kimlikleri)
  sort: "name",
  selected: new Set(),
  lastClicked: null,
  scanning: false,
  print: ayarlar(),
  inboxCount: 0,
};

try {
  const v = JSON.parse(localStorage.getItem("stl-arsiv:gorunum") || "{}");
  if (v.shelf) S.shelf = v.shelf;
  if (v.sort) S.sort = v.sort;
} catch {}
const saveView = () => {
  try {
    localStorage.setItem("stl-arsiv:gorunum", JSON.stringify({ shelf: S.shelf, sort: S.sort }));
  } catch {}
};

export const byId = (id) => S.figs.find((f) => f.id === id);

export async function call(cmd, args) {
  try {
    return await invoke(cmd, args);
  } catch (e) {
    console.error(cmd, e);
    toast(`Hata: ${e}`, "error");
    throw e;
  }
}

// ---------------- Veri ----------------

export async function reload() {
  [S.folders, S.figs] = await Promise.all([call("list_folders"), call("list_figures")]);
  for (const id of [...S.selected]) if (!byId(id)) S.selected.delete(id);
  renderAll();
  queuePreviews();
}

async function loadSettings() {
  S.print = ayarlar((await call("get_setting", { key: "print" })) || {});
}

export async function savePrint(patch) {
  const cur = (await call("get_setting", { key: "print" })) || {};
  const next = { ...cur, ...patch };
  await call("set_setting", { key: "print", value: next });
  S.print = ayarlar(next);
}

export async function rescan() {
  if (!S.folders.length || S.scanning) return;
  S.scanning = true;
  $("#rescan").disabled = true;
  setProgress("Taranıyor…");
  let s;
  try {
    s = await call("scan_all");
    const parts = [`${fmtNum(s.total)} kayıt`];
    if (s.added) parts.push(`${fmtNum(s.added)} yeni`);
    if (s.moved) parts.push(`${s.moved} taşınmış kayıt eşleşti`);
    if (s.missing) parts.push(`${s.missing} kayıp`);
    if (s.imported) parts.push(`eski arşivden ${s.imported} kayıt aktarıldı`);
    setProgress("Tarama bitti: " + parts.join(", "));
  } catch {
    setProgress("Tarama yarıda kaldı.");
  } finally {
    S.scanning = false;
    $("#rescan").disabled = false;
  }
  await loadSettings();
  await reload();
  if (s?.unreachable?.length) {
    await message(
      `Şu klasörlere ulaşılamadı:\n\n${s.unreachable.join("\n")}\n\nDisk takılı değilse takıp "Yeniden tara"ya bas. Takılıysa Sistem Ayarları → Gizlilik ve Güvenlik → Dosyalar ve Klasörler bölümünden STL Arşivi'ne izin ver. Bu klasörlerdeki kayıtların durum, not ve kapakları korunuyor.`,
      { title: "Klasöre ulaşılamadı", kind: "warning" }
    );
  }
}

async function addFolders() {
  const picked = await open({ directory: true, multiple: true, title: "Arşiv klasörü seç (ör. harici disk)" });
  if (!picked) return;
  for (const p of [].concat(picked)) await call("add_folder", { path: p });
  await reload();
  await rescan();
}

listen("scan-progress", (e) => {
  const { found, folder, current } = e.payload;
  const name = folder.split(/[\\/]/).filter(Boolean).pop();
  setProgress(`Taranıyor: ${name} — ${fmtNum(found)} kayıt${current ? " · " + current : ""}`);
});

listen("scan-batch", async () => {
  if (!S.scanning) return;
  [S.folders, S.figs] = await Promise.all([invoke("list_folders"), invoke("list_figures")]);
  renderSidebar();
  renderGrid();
});

export function setProgress(t) {
  $("#progress").textContent = t;
}

// ---------------- Önizlemeler ----------------
// Görseli olmayan ama STL'si olan figürler için önizleme çizilir. Küçük figürler kendiliğinden,
// büyükleri "Eksik önizlemeleri çiz" ile (yavaş disklerde yüzlerce MB okumak gerekebilir).

const AUTO_LIMIT = 60 * 1048576;
let previewRunning = false;
let previewStop = false;
const previewFailed = new Set();

const needsPreview = (f) => !f.missing && f.stl_count > 0 && !f.images.length && !previewFailed.has(f.id);

async function renderFigurePreview(f) {
  const files = f.tek ? [] : (await call("get_figure", { id: f.id })).files;
  const geo = await loadFigure(f, files, { butce: 400 * 1048576, ucgen: 1_500_000 });
  if (!geo) return;
  const url = renderPreview(geo);
  geo.dispose();
  const path = await invoke("save_preview", { id: f.id, dataUrl: url });
  for (const x of new Set([f, byId(f.id)])) if (x) Object.assign(x, { has_preview: true, images: [path, ...x.images.filter((i) => !i.includes("/thumbs/"))] });
  updateCard(byId(f.id) || f);
}

async function queuePreviews(all = false) {
  if (previewRunning || S.scanning) return;
  previewRunning = true;
  previewStop = false;
  const bar = $("#preview-bar");
  try {
    for (;;) {
      if (previewStop || S.scanning) break;
      const todo = S.figs.filter((f) => needsPreview(f) && (all || f.stl_size <= AUTO_LIMIT));
      if (!todo.length) break;
      const f = todo[0];
      if (all) {
        bar.hidden = false;
        $("#preview-text").textContent = `Önizleme çiziliyor: ${f.name} (${fmtNum(todo.length)} kaldı)`;
      } else setProgress(`Önizleme çiziliyor: ${f.name}`);
      try {
        await renderFigurePreview(f);
      } catch (e) {
        console.warn("önizleme", f.rel, e);
        previewFailed.add(f.id);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    previewRunning = false;
    bar.hidden = true;
    if (!S.scanning) setProgress(summaryText());
    renderToolbar();
  }
}

$("#preview-stop").addEventListener("click", () => (previewStop = true));

// ---------------- Filtre / sıralama ----------------

const hasImage = (f) => f.images.length > 0;
const onlyArchive = (f) => f.types.arsiv && !["stl", "lys", "chitubox", "dilim", "3mf", "obj"].some((t) => f.types[t]);

const FILTERS = [
  { key: "gorselli", label: "Görseli olan", test: hasImage, not: "gorselsiz" },
  { key: "gorselsiz", label: "Görseli olmayan", test: (f) => !hasImage(f), not: "gorselli" },
  { key: "destekli", label: "Destekli dosyası var", test: (f) => f.destekli },
  { key: "desteksiz", label: "Desteksiz dosyası var", test: (f) => f.desteksiz },
  { key: "arsiv", label: "Sadece arşiv (açılmamış)", test: onlyArchive },
  { key: "notlu", label: "Notu olan", test: (f) => !!f.notes },
];

function shelfFilter(f) {
  const [kind, ...rest] = S.shelf.split(":");
  const v = rest.join(":");
  if (kind === "kayip") return f.missing;
  if (f.missing) return false;
  switch (kind) {
    case "tum":
      return !f.parca;
    case "favori":
      return f.fav;
    case "kat":
      return f.kategori === v;
    case "seri": {
      const [k, s] = v.split("\u0001");
      return f.kategori === k && f.seri === s;
    }
    case "durum":
      return !f.parca && f.status === v;
    case "etiket":
      return f.tags.includes(v);
    case "klasor":
      return f.folder_id === Number(v);
  }
  return true;
}

export function visible() {
  const words = trLower(S.q).trim().split(/\s+/).filter(Boolean);
  const list = S.figs.filter((f) => {
    if (!shelfFilter(f)) return false;
    for (const k of S.filters) if (!FILTERS.find((x) => x.key === k).test(f)) return false;
    if (words.length) {
      const hay = trLower([f.name, f.seri, f.kategori, katAd(f.kategori), f.notes, f.tags.join(" "), STATUS[f.status]?.label].join(" "));
      if (!words.every((w) => hay.includes(w)) && !(S.fileHits && S.fileHits.has(f.id))) return false;
    }
    return true;
  });
  const cmp = {
    name: (a, b) => trCompare(a.seri || "￿", b.seri || "￿") || trCompare(a.name, b.name),
    recent: (a, b) => b.mtime - a.mtime,
    size: (a, b) => b.size - a.size,
    status: (a, b) => STATUS[b.status].order - STATUS[a.status].order || trCompare(a.name, b.name),
    added: (a, b) => b.id - a.id,
  }[S.sort];
  return list.sort(cmp);
}

const summaryText = () => {
  const real = S.figs.filter((f) => !f.missing && !f.parca);
  return `${fmtNum(real.length)} figür, ${fmtSize(real.reduce((t, f) => t + f.size, 0))}`;
};

// ---------------- Çizim ----------------

export function renderAll() {
  renderSidebar();
  renderToolbar();
  renderGrid();
  refreshDetail();
}

function navItem({ key, label, count, color, sub = false, extra = "", title = "" }) {
  const dot = color ? `<span class="dot" style="background:${color}"></span>` : "";
  return `<li class="${S.shelf === key ? "active" : ""}${sub ? " sub" : ""}" data-shelf="${esc(key)}" title="${esc(title)}">
    ${dot}<span class="label">${esc(label)}</span><span class="cnt">${count}</span>${extra}</li>`;
}

export function renderSidebar() {
  const live = S.figs.filter((f) => !f.missing);
  const figs = live.filter((f) => !f.parca);
  let h = navItem({ key: "tum", label: "Tüm figürler", count: fmtNum(figs.length) });
  h += navItem({
    key: "gelen",
    label: "Gelen kutusu",
    count: S.inboxCount || "",
    extra: S.inboxCount ? '<span class="dot amber"></span>' : "",
    title: "İndirilenler klasöründeki yeni model dosyaları",
  });
  const favs = live.filter((f) => f.fav).length;
  if (favs) h += navItem({ key: "favori", label: "★ Favoriler", count: favs });
  const missing = S.figs.filter((f) => f.missing).length;
  if (missing) h += navItem({ key: "kayip", label: "Kayıp kayıtlar", count: missing, color: "#64748b", title: "Diskte artık bulunamayan kayıtlar" });
  $("#nav-main").innerHTML = h;

  // Raflar: kategoriler ve seçili kategorinin serileri
  const cats = [...new Set(live.map((f) => f.kategori))].sort(katSira);
  const [kind, val = ""] = S.shelf.split(":");
  const openCat = kind === "kat" ? val : kind === "seri" ? val.split("\u0001")[0] : null;
  $("#nav-shelves").innerHTML =
    cats
      .map((k) => {
        const inCat = live.filter((f) => f.kategori === k);
        let s = navItem({ key: `kat:${k}`, label: katAd(k), count: inCat.length });
        if (k === openCat && k !== PARCA_KAT) {
          const series = [...new Set(inCat.map((f) => f.seri).filter(Boolean))].sort(trCompare);
          for (const sr of series) s += navItem({ key: `seri:${k}\u0001${sr}`, label: sr, count: inCat.filter((f) => f.seri === sr).length, sub: true });
        }
        return s;
      })
      .join("") || `<li class="hint">Klasör ekleyince kategoriler burada görünür.</li>`;

  const counts = {};
  for (const f of figs) counts[f.status] = (counts[f.status] || 0) + 1;
  $("#nav-status").innerHTML = STATUSES.map((s) => navItem({ key: `durum:${s.key}`, label: s.label, count: counts[s.key] || 0, color: s.color })).join("");

  const tagCounts = new Map();
  for (const f of live) for (const t of f.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
  $("#nav-tags").innerHTML = tagCounts.size
    ? [...tagCounts].sort((a, b) => trCompare(a[0], b[0])).map(([t, c]) => navItem({ key: `etiket:${t}`, label: "# " + t, count: c })).join("")
    : `<li class="hint">Figürlere etiket ekleyince burada görünür.</li>`;

  $("#nav-folders").innerHTML = S.folders.length
    ? S.folders
        .map((fo) =>
          navItem({
            key: `klasor:${fo.id}`,
            label: fo.path.split(/[\\/]/).filter(Boolean).pop() || fo.path,
            count: !fo.reachable ? "takılı değil" : fo.writable ? fo.count : `${fo.count} · salt okunur`,
            title: fo.path,
            extra: `<button class="x" data-remove-folder="${fo.id}" title="Klasörü arşivden çıkar">×</button>`,
          })
        )
        .join("")
    : `<li class="hint">Henüz klasör eklenmedi.</li>`;
}

function renderToolbar() {
  $("#filters").innerHTML = FILTERS.map(
    (x) => `<button class="chip-btn${S.filters.has(x.key) ? " on" : ""}" data-filter="${x.key}">${esc(x.label)}</button>`
  ).join("");
  $("#sort").value = S.sort;
  const missingPrev = S.figs.filter((f) => needsPreview(f)).length;
  $("#btn-previews").textContent = missingPrev ? `Eksik önizlemeleri çiz (${fmtNum(missingPrev)})` : "Eksik önizlemeleri çiz";
  $("#forget-missing").classList.toggle("hidden", S.shelf !== "kayip");
  $("#filters").classList.toggle("hidden", S.shelf === "gelen");
}

function cardImage(f) {
  if (!f.images.length) {
    const hint = f.missing ? "Dosya bulunamadı" : f.stl_count ? "STL var, önizleme çizilebilir" : onlyArchive(f) ? "Arşiv dosyası, açılmamış" : "Görsel yok";
    return `<div class="ph"><b>${esc(basHarf(f.name))}</b><small>${hint}</small></div>`;
  }
  return `<img src="${esc(imgSrc(f.images[0]))}" data-i="0" alt="" loading="lazy" />`;
}

function chips(f) {
  const out = [];
  if (f.h) out.push(`${fmtNum(f.h / 10, 1)} cm`);
  const types = Object.entries(f.types)
    .filter(([t]) => !["gorsel", "diger"].includes(t))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([t, n]) => `${n} ${TYPE_LABEL[t] || t}`);
  out.push(...types, fmtSize(f.size));
  return out.map((c) => `<span>${esc(c)}</span>`).join("");
}

function card(f) {
  const s = STATUS[f.status];
  const badge =
    f.status !== "yeni"
      ? `<span class="pill" style="--c:${s.color}">${s.label}</span>`
      : f.is_tag
        ? `<span class="pill" style="--c:#7a6a99">${esc(f.is_tag)}</span>`
        : "";
  const sub = f.tek ? (f.seri ? `${f.seri} · ${katAd(f.kategori)}` : katAd(f.kategori)) : [f.seri, katAd(f.kategori)].filter(Boolean).join(" · ");
  return `<div class="card ${S.selected.has(f.id) ? "sel" : ""} ${f.missing ? "missing" : ""}" data-id="${f.id}" tabindex="0">
    <div class="thumb">${cardImage(f)}</div>
    ${badge}
    <button class="star ${f.fav ? "on" : ""}" data-fav="${f.id}" title="Favori">★</button>
    <div class="meta">
      <div class="name" title="${esc(f.name)}">${esc(f.name)}</div>
      <div class="sub">${esc(sub)}</div>
      <div class="chips">${chips(f)}</div>
    </div>
  </div>`;
}

export function renderGrid() {
  const grid = $("#grid");
  if (S.shelf === "gelen") return openInbox();
  const list = visible();
  $("#count").textContent = `${fmtNum(list.length)} kayıt, ${fmtSize(list.reduce((t, f) => t + f.size, 0))}`;
  $("#empty").classList.toggle("hidden", S.folders.length > 0);
  const [kind] = S.shelf.split(":");
  if (kind === "kat" && S.sort === "name" && list.some((f) => f.seri)) {
    const groups = new Map();
    for (const f of list) groups.set(f.seri || "", (groups.get(f.seri || "") || []).concat([f]));
    const keys = [...groups.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : trCompare(a, b)));
    grid.innerHTML = keys
      .map((k) => `<h3 class="group">${esc(k || "Diğerleri")} <span>${groups.get(k).length}</span></h3>${groups.get(k).map(card).join("")}`)
      .join("");
  } else {
    grid.innerHTML = list.length ? list.map(card).join("") : S.folders.length ? `<div class="none">Bu görünümde kayıt yok.</div>` : "";
  }
}

export function updateCard(f) {
  const el = document.querySelector(`.card[data-id="${f.id}"]`);
  if (!el) return;
  el.outerHTML = card(f);
}

// Görsel yüklenemezse sıradaki adaya geç, hiçbiri yoksa baş harfler.
document.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (img.tagName !== "IMG" || !img.closest(".card")) return;
    const f = byId(Number(img.closest(".card").dataset.id));
    const i = Number(img.dataset.i) + 1;
    if (f && i < f.images.length) {
      img.dataset.i = i;
      img.src = imgSrc(f.images[i]);
    } else if (f) img.parentElement.innerHTML = `<div class="ph"><b>${esc(basHarf(f.name))}</b><small>Görsel açılamadı</small></div>`;
  },
  true
);

// ---------------- Olaylar ----------------

$("#sidebar").addEventListener("click", async (e) => {
  const rm = e.target.closest("[data-remove-folder]");
  if (rm) {
    e.stopPropagation();
    const fo = S.folders.find((f) => f.id === Number(rm.dataset.removeFolder));
    const ok = await confirm(
      `"${fo.path}" klasörü arşivden çıkarılsın mı?\n\nDosyalar silinmez; ama bu klasördeki kayıtların durum, not, etiket ve kapakları arşivden kaldırılır.`,
      { title: "Klasörü çıkar", kind: "warning", okLabel: "Çıkar", cancelLabel: "Vazgeç" }
    );
    if (!ok) return;
    if (S.shelf === `klasor:${fo.id}`) S.shelf = "tum";
    await call("remove_folder", { id: fo.id });
    return reload();
  }
  const li = e.target.closest("li[data-shelf]");
  if (!li) return;
  S.shelf = li.dataset.shelf;
  saveView();
  renderSidebar();
  renderToolbar();
  renderGrid();
  $("#grid").scrollTop = 0;
});

$("#filters").addEventListener("click", (e) => {
  const b = e.target.closest("[data-filter]");
  if (!b) return;
  const k = b.dataset.filter;
  if (S.filters.has(k)) S.filters.delete(k);
  else {
    S.filters.add(k);
    const not = FILTERS.find((x) => x.key === k).not;
    if (not) S.filters.delete(not);
  }
  renderToolbar();
  renderGrid();
});

const searchFiles = debounce(async (q) => {
  S.fileHits = q.trim().length >= 3 ? new Set(await invoke("search_files", { q: q.trim() }).catch(() => [])) : null;
  if (S.q === q) renderGrid();
}, 250);

$("#search").addEventListener(
  "input",
  debounce((e) => {
    S.q = e.target.value;
    renderGrid();
    searchFiles(S.q);
  }, 120)
);
$("#sort").addEventListener("change", (e) => {
  S.sort = e.target.value;
  saveView();
  renderGrid();
});

$("#grid").addEventListener("click", (e) => {
  const star = e.target.closest("[data-fav]");
  if (star) {
    e.stopPropagation();
    return toggleFav([Number(star.dataset.fav)]);
  }
  const el = e.target.closest(".card");
  if (!el) return;
  const id = Number(el.dataset.id);
  if (e.metaKey || e.ctrlKey) {
    S.selected.has(id) ? S.selected.delete(id) : S.selected.add(id);
  } else if (e.shiftKey && S.lastClicked != null) {
    const ids = visible().map((f) => f.id);
    const [a, b] = [ids.indexOf(S.lastClicked), ids.indexOf(id)].sort((x, y) => x - y);
    if (a >= 0) ids.slice(a, b + 1).forEach((x) => S.selected.add(x));
  } else {
    S.selected = new Set([id]);
  }
  S.lastClicked = id;
  $$(".card").forEach((c) => c.classList.toggle("sel", S.selected.has(Number(c.dataset.id))));
  if (S.selected.size === 1) openDetail(id);
  else refreshDetail();
});

$("#grid").addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("card")) {
    e.preventDefault();
    const id = Number(e.target.dataset.id);
    S.selected = new Set([id]);
    openDetail(id);
  }
});

export async function toggleFav(ids) {
  const fav = !ids.every((id) => byId(id)?.fav);
  await call("set_fav", { ids, fav });
  for (const id of ids) {
    const f = byId(id);
    if (f) {
      f.fav = fav;
      updateCard(f);
    }
  }
  renderSidebar();
  refreshDetail();
}

$("#add-folder").addEventListener("click", addFolders);
$("#empty-add").addEventListener("click", addFolders);
$("#rescan").addEventListener("click", rescan);
$("#btn-previews").addEventListener("click", () => queuePreviews(true));
$("#btn-csv").addEventListener("click", exportCsv);
$("#btn-settings").addEventListener("click", () => openSettings());
$("#forget-missing").addEventListener("click", async () => {
  const n = S.figs.filter((f) => f.missing).length;
  const ok = await confirm(`Bulunamayan ${n} kayıt arşivden silinsin mi? (Durum, not ve etiketleri de silinir.)`, {
    title: "Kayıpları temizle",
    kind: "warning",
    okLabel: "Sil",
    cancelLabel: "Vazgeç",
  });
  if (!ok) return;
  await call("forget_missing");
  S.shelf = "tum";
  reload();
});

document.addEventListener("keydown", (e) => {
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
  if (((e.metaKey || e.ctrlKey) && e.key === "f") || (e.key === "/" && !typing)) {
    e.preventDefault();
    $("#search").focus();
  }
  if (e.key === "Escape" && !typing && !document.querySelector("dialog[open], .overlay:not([hidden])")) {
    if (detailId() != null || S.selected.size) closeDetail();
  }
});

// ---------------- CSV ----------------

async function exportCsv() {
  const list = visible();
  const path = await save({ title: "Listeyi kaydet", defaultPath: "stl-arsivi.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (!path) return;
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["Ad", "Kategori", "Seri", "Durum", "Favori", "Etiketler", "Boyut (MB)", "Dosya sayısı", "STL", "Lychee", "Chitubox", "Arşiv", "Destekli", "Desteksiz", "Boy (cm)", "Reçine (ml)", "Not", "Konum"]];
  for (const f of list)
    rows.push([
      f.name,
      katAd(f.kategori),
      f.seri,
      STATUS[f.status].label,
      f.fav ? "Evet" : "",
      f.tags.join(", "),
      fmtNum(f.size / 1048576, 1),
      f.file_count,
      f.types.stl || 0,
      f.types.lys || 0,
      f.types.chitubox || 0,
      f.types.arsiv || 0,
      f.destekli ? "Evet" : "",
      f.desteksiz ? "Evet" : "",
      f.h ? fmtNum(f.h / 10, 1) : "",
      f.ml ? fmtNum(f.ml, 0) : "",
      f.notes,
      f.rel,
    ]);
  // Türkçe Excel ';' ayırıcı ve BOM bekler.
  const text = "﻿" + rows.map((r) => r.map(q).join(";")).join("\r\n");
  await call("write_text", { path, content: text });
  toast(`${fmtNum(list.length)} kayıt kaydedildi`);
}

// ---------------- Baskı ayarları ----------------

export function openSettings(after) {
  const d = $("#settings");
  const f = $("#settings-form");
  const a = S.print;
  const sel = f.yazici;
  sel.innerHTML =
    YAZICILAR.map((y) => `<option${y.ad === a.yazici ? " selected" : ""}>${esc(y.ad)}</option>`).join("") +
    `<option${YAZICILAR.some((y) => y.ad === a.yazici) ? "" : " selected"}>Diğer (ölçüleri kendim gireceğim)</option>`;
  for (const k of ["fiyat", "yogunluk", "doluluk", "duvar", "destek", "x", "y", "z"]) f[k].value = a[k];
  sel.onchange = () => {
    const y = YAZICILAR.find((v) => v.ad === sel.value);
    if (y) [f.x.value, f.y.value, f.z.value] = [y.x, y.y, y.z];
  };
  d.onclose = async () => {
    if (d.returnValue !== "kaydet") return;
    await savePrint({
      fiyat: +f.fiyat.value,
      yogunluk: +f.yogunluk.value,
      doluluk: Math.max(0, Math.min(100, +f.doluluk.value)),
      duvar: +f.duvar.value,
      destek: +f.destek.value,
      x: +f.x.value,
      y: +f.y.value,
      z: +f.z.value,
      yazici: sel.value,
    });
    toast("Ayarlar kaydedildi");
    after?.();
  };
  d.returnValue = "";
  d.showModal();
}

// ---------------- Başlangıç ----------------

(async () => {
  await loadSettings();
  await reload();
  refreshInboxCount();
  setInterval(() => !document.hidden && refreshInboxCount(), 60_000);
  if (S.folders.length) rescan();
  else setProgress("Başlamak için arşiv klasörünü ekle.");
})();

export { stlListesi };
