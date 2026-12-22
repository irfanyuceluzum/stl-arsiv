// Araç çubuğu ve kart ızgarası. Gelen kutusu gibi tam sayfa görünümler PAGES'e kaydolur.
import { invoke } from "@tauri-apps/api/core";
import { $, $$, STATUS, TYPE_LABEL, debounce, esc, fmtNum, fmtSize, imgSrc, trCompare } from "./util.js";
import { basHarf, katAd } from "./rules.js";
import { S, byId, on, online, saveView, toggleFav, usableImages } from "./state.js";
import { FILTERS, onlyArchive, visible } from "./filters.js";
import { needsPreview } from "./previews.js";
import { openDetail, refreshDetail } from "./detail.js";

const PAGES = {};
export const registerPage = (shelf, render) => (PAGES[shelf] = render);

function renderToolbar() {
  $("#filters").innerHTML = FILTERS.map(
    (x) => `<button class="chip-btn${S.filters.has(x.key) ? " on" : ""}" data-filter="${x.key}">${esc(x.label)}</button>`
  ).join("");
  $("#sort").value = S.sort;
  const missingPrev = S.figs.filter((f) => needsPreview(f)).length;
  $("#btn-previews").textContent = missingPrev ? `Eksik önizlemeleri çiz (${fmtNum(missingPrev)})` : "Eksik önizlemeleri çiz";
  $("#forget-missing").classList.toggle("hidden", S.shelf !== "kayip");
}

/** Kart görseli adayları: önce yerel küçük kopya (disk takılı olmasa da görünür). */
const cardImages = (f) => [...(f.thumb ? [f.thumb] : []), ...usableImages(f)];

function cardImage(f) {
  const imgs = cardImages(f);
  if (!imgs.length) {
    const hint = f.missing ? "Dosya bulunamadı" : f.images.length ? "Disk takılı değil" : f.stl_count && online(f) ? "STL var, önizleme çizilebilir" : onlyArchive(f) ? "Arşiv dosyası, açılmamış" : "Görsel yok";
    return `<div class="ph"><b>${esc(basHarf(f.name))}</b><small>${hint}</small></div>`;
  }
  return `<img src="${esc(imgSrc(imgs[0]))}" data-i="0" alt="" loading="lazy" />`;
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
  const page = PAGES[S.shelf];
  $("#main").classList.toggle("page", !!page);
  $("#empty").classList.toggle("hidden", S.folders.length > 0 || !!page);
  if (page) return page();
  const list = visible();
  $("#count").textContent = `${fmtNum(list.length)} kayıt, ${fmtSize(list.reduce((t, f) => t + f.size, 0))}`;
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
    if (f && i < cardImages(f).length) {
      img.dataset.i = i;
      img.src = imgSrc(cardImages(f)[i]);
    } else if (f) img.parentElement.innerHTML = `<div class="ph"><b>${esc(basHarf(f.name))}</b><small>${online(f) ? "Görsel açılamadı" : "Disk takılı değil"}</small></div>`;
  },
  true
);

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

on("data", () => {
  renderToolbar();
  renderGrid();
});
on("view", () => {
  renderToolbar();
  renderGrid();
});
on("counts", renderToolbar);
on("card", updateCard);
