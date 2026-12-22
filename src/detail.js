// Figür detay paneli: görseller, durum, bilgiler, satışlar, etiket/not, dosyalar.
import { invoke } from "@tauri-apps/api/core";
import { confirm } from "@tauri-apps/plugin-dialog";
import { $, $$, BIN, IS_MAC, esc, fmtNum, fmtSize, imgSrc, STATUSES, STATUS, TYPE_LABEL, toast, trCompare } from "./util.js";
import { katAd } from "./rules.js";
import { S, byId, call, folderOf, on, online, reload, toggleFav, usableImages } from "./state.js";
import { visible } from "./filters.js";
import { calcChange, calcClick, calcHtml, measure, rerenderCalc, startCalc } from "./calc.js";
import { open3d } from "./view3d.js";
import { openSettings } from "./settings.js";
import { openSale, salesHtml } from "./sales.js";
import { openCover } from "./cover.js";

const panel = $("#detail");
let current = null; // açık figürün kimliği
let detail = null; // get_figure sonucu
let mainImg = 0;

export const detailId = () => current;

export async function openDetail(id) {
  current = id;
  detail = null;
  mainImg = 0;
  startCalc(byId(id));
  panel.classList.remove("hidden");
  panel.scrollTop = 0;
  render();
  try {
    detail = await invoke("get_figure", { id });
  } catch {
    detail = { files: [], folder_images: [], path: "" };
  }
  if (current !== id) return;
  const f = byId(id);
  if (!f) return closeDetail();
  startCalc(f, detail.files);
  render();
}

export function closeDetail() {
  current = null;
  S.selected.clear();
  $$(".card.sel").forEach((c) => c.classList.remove("sel"));
  panel.classList.add("hidden");
  panel.innerHTML = "";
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
  panel.classList.remove("hidden");
  panel.innerHTML = `
    <div class="d-head"><h2>${n} kayıt seçili</h2><button class="icon-btn" data-act="close" title="Kapat">×</button></div>
    <div class="d-body">
      <h4>Durumu değiştir</h4>${statusButtons(null)}
      <h4>Etiket ekle</h4>${tagInput()}
      <div class="actions"><button class="btn" data-act="fav-bulk">★ Favori yap / kaldır</button></div>
      <p class="muted small">⌘/Ctrl + tık ile seçime ekle, Shift + tık ile aralık seç.</p>
    </div>`;
}

/** Yeniden çizimde yazılan metin, imleç ve kaydırma yeri korunur. */
function keepFocus() {
  const el = document.activeElement;
  const top = panel.scrollTop;
  const typing = panel.contains(el) && ["notes", "tag-input"].includes(el.id);
  const { id, value, selectionStart: a, selectionEnd: b } = typing ? el : {};
  const owner = typing && el.dataset.id;
  return () => {
    panel.scrollTop = top;
    const next = typing && document.getElementById(id);
    if (!next || (owner && next.dataset.id !== owner)) return;
    next.value = value;
    next.focus({ preventScroll: true });
    next.setSelectionRange(a, b);
  };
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
  const usable = usableImages(f);
  const imgs = usable.length || !f.thumb ? usable : [f.thumb];
  if (mainImg >= imgs.length) mainImg = 0;
  const on = online(f);
  const hasStl = f.stl_count > 0;
  const where = [katAd(f.kategori), f.seri, f.is_tag].filter(Boolean).join(" / ");
  const folder = folderOf(f);
  const readOnly = folder?.reachable && !folder.writable;
  const content = Object.entries(f.types)
    .sort((a, b) => b[1] - a[1])
    .map(([t, n]) => `${TYPE_LABEL[t] || t} ${n}`)
    .join(", ");

  const restore = keepFocus();
  panel.innerHTML = `
    <div class="d-head">
      <button class="icon-btn" data-act="prev" title="Önceki (←)">‹</button>
      <button class="icon-btn" data-act="next" title="Sonraki (→)">›</button>
      <h2 title="${esc(f.name)}">${esc(f.name)}</h2>
      <button class="icon-btn star ${f.fav ? "on" : ""}" data-act="fav" title="Favori">★</button>
      <button class="icon-btn" data-act="close" title="Kapat (Esc)">×</button>
    </div>
    <div class="media">
      ${imgs.length ? `<img class="main-img" src="${esc(imgSrc(imgs[mainImg]))}" alt="" />` : `<div class="main-img ph"><small>${hasStl ? "Önizleme yok. “3D görüntüle” ile oluştur." : f.images.length ? "Disk takılı değil" : "Görsel yok"}</small></div>`}
      ${imgs.length > 1 ? `<div class="strip">${imgs.map((p, i) => `<img src="${esc(imgSrc(p))}" data-img="${i}" class="${i === mainImg ? "on" : ""}" alt="" loading="lazy" />`).join("")}</div>` : ""}
    </div>
    <div class="d-body">
      <p class="where">${esc(where)}</p>
      ${f.missing ? `<p class="warn">Bu kayıt diskte bulunamadı (silinmiş, taşınmış ya da adı değişmiş).</p>` : ""}
      ${!f.missing && !on ? `<p class="note">Disk takılı değil. Durum, not, etiket ve satışları yine de düzenleyebilirsin; dosyalar için diski tak.</p>` : ""}
      <div class="actions wrap">
        <button class="btn" data-act="cover" ${f.missing ? "disabled" : ""}>Kapağı değiştir</button>
        <button class="btn" data-act="view3d" ${hasStl && on ? "" : "disabled"} title="Döndür, incele; istediğin açıyı kartın önizlemesi yap">3D görüntüle</button>
        <button class="btn" data-act="reveal" ${on ? "" : "disabled"}>${IS_MAC ? "Finder'da aç" : "Klasörü aç"}</button>
        <button class="btn danger" data-act="delete" ${!on || readOnly ? "disabled" : ""} title="${readOnly ? "Disk salt okunur" : "Çöp Sepeti'ne taşı"}">Sil</button>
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

      <h4>Satışlar</h4>
      ${salesHtml(f)}

      <h4>Etiketler</h4>
      <div class="chips-row">${f.tags.map((t) => `<span class="chip">${esc(t)}<button data-untag="${esc(t)}">×</button></span>`).join("")}</div>
      ${tagInput()}

      <h4>Not</h4>
      <textarea id="notes" data-id="${f.id}" rows="3" placeholder="Filament/reçine, renk, fiyat, müşteri…">${esc(f.notes)}</textarea>

      <h4>Konum</h4>
      <div class="loc"><code>${esc(detail?.path || f.rel)}</code><button class="btn small" data-act="copy">Kopyala</button></div>

      <h4>Dosyalar <span class="muted small">${fmtNum(f.file_count)}</span></h4>
      <div id="files">${detail ? filesHtml(f) : '<p class="muted">Yükleniyor…</p>'}</div>
    </div>`;
  restore();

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

// ---------------- Silme ----------------

async function deleteFigure(f) {
  const what = f.tek ? "dosya" : `klasör (${fmtNum(f.file_count)} dosya)`;
  const ok = await confirm(
    `“${f.name}” silinsin mi?\n\n${detail?.path || f.rel}\n${what}, ${fmtSize(f.size)}\n\n${BIN} taşınır; oradan geri alabilirsin.${IS_MAC ? "" : " (Çıkarılabilir USB belleklerde Windows dosyayı kalıcı silebilir.)"} Bu kaydın durum, not, etiket ve kapak bilgileri arşivden kaldırılır; satış kayıtları kalır.`,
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
  toast(`“${f.name}” ${BIN} taşındı`);
  if (next != null && byId(next)) {
    S.selected = new Set([next]);
    openDetail(next);
  }
}

// ---------------- Olaylar ----------------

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
      return open3d(f, detail?.files);
    case "reveal":
      return call("reveal_file", { id: f.id, inner: "" });
    case "delete":
      return deleteFigure(f);
    case "copy":
      await navigator.clipboard.writeText(detail?.path || f.rel);
      return toast("Konum kopyalandı");
    case "measure":
      return measure(f);
    case "sale-new":
      return openSale({ figure: f });
    case "sale-edit":
      return openSale({ sale: S.sales.find((s) => s.id === Number(t.closest("[data-sale]").dataset.sale)) });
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

  if (f) await calcClick(e, f);
});

panel.addEventListener("change", (e) => {
  const f = byId(current);
  if (f) calcChange(e, f);
});

panel.addEventListener("keydown", async (e) => {
  if (e.target.id === "tag-input" && e.key === "Enter") {
    const name = e.target.value.trim();
    if (!name) return;
    await call("add_tag", { ids: current != null ? [current] : [...S.selected], name });
    await reload();
    document.getElementById("tag-input")?.focus();
  }
});

// Not her tuşta kaydedilir: panel yenilense ya da başka figüre geçilse de yazılan kaybolmaz.
panel.addEventListener("input", (e) => {
  if (e.target.id !== "notes") return;
  const f = byId(Number(e.target.dataset.id));
  if (!f) return;
  f.notes = e.target.value;
  call("set_notes", { id: f.id, notes: f.notes });
});

// Açılamayan görsel: büyükse küçük kopyaya düş, şeritteyse gizle (disk takılı olmayabilir).
panel.addEventListener(
  "error",
  (e) => {
    const img = e.target;
    if (img.tagName !== "IMG") return;
    const f = byId(current);
    if (img.dataset.img != null) return img.remove();
    if (f?.thumb && !img.dataset.fallback) {
      img.dataset.fallback = "1";
      img.src = imgSrc(f.thumb);
    } else img.outerHTML = `<div class="main-img ph"><small>${f && !online(f) ? "Disk takılı değil" : "Görsel açılamadı"}</small></div>`;
  },
  true
);

document.addEventListener("keydown", (e) => {
  if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) return;
  if (current == null || document.querySelector("dialog[open], .overlay:not([hidden])")) return;
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
});

on("data", refreshDetail);
on("counts", refreshDetail);
on("card", (f) => f.id === current && refreshDetail());
