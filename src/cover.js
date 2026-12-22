// Kapak seçimi: klasördeki görseller, internette arama, bilgisayardan (sürükle-bırak / seç / yapıştır).
import { invoke } from "@tauri-apps/api/core";
import { $, $$, esc, imgSrc, toast } from "./util.js";
import { aramaMetni } from "./rules.js";
import { call, reload } from "./state.js";

const box = $("#cover");
let fig = null;
let det = null;

export function openCover(f, detail) {
  fig = f;
  det = detail;
  $("#k-name").textContent = f.name;
  $("#k-query").value = aramaMetni(f);
  $("#k-results").innerHTML = "";
  box.hidden = false;
  const local = localImages();
  tab(local.length > 0 ? "folder" : "search");
}

function close() {
  box.hidden = true;
  fig = null;
}

/** Klasördeki görseller + uygulamanın çizdiği önizleme + 3MF küçük resmi. */
function localImages() {
  const seen = new Set();
  const out = [];
  for (const p of [...(det?.folder_images || []), ...fig.images]) {
    const key = p.split("?v=")[0];
    if (/^https?:/i.test(p) || seen.has(key) || key.includes("/covers/")) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

function tab(name) {
  $$("#cover [data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  $$("#cover [data-pane]").forEach((p) => (p.hidden = p.dataset.pane !== name));
  if (name === "folder") {
    const imgs = localImages();
    $("#k-folder").innerHTML =
      `<button class="tile auto ${fig.cover ? "" : "on"}" data-auto><span>Otomatik</span><small>Klasördeki ilk görsel</small></button>` +
      imgs.map((p) => `<button class="tile" data-path="${esc(p)}"><img src="${esc(imgSrc(p))}" alt="" loading="lazy"></button>`).join("");
  }
  if (name === "search" && !$("#k-results").children.length) search();
}

async function search() {
  const q = $("#k-query").value.trim();
  if (!q) return;
  const out = $("#k-results");
  out.innerHTML = `<p class="muted">Aranıyor…</p>`;
  try {
    const r = await invoke("search_images", { q });
    if (!r.hits.length) {
      out.innerHTML = `<p class="muted">Sonuç bulunamadı. Aramayı değiştir ya da görseli tarayıcıdan bu pencereye sürükle.</p>`;
      return;
    }
    out.innerHTML = r.hits
      .map(
        (h, i) =>
          `<button class="tile" data-hit="${i}" title="${esc(h.title)}"><img src="${esc(h.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer"></button>`
      )
      .join("") + `<p class="muted small src">Kaynak: ${r.source}</p>`;
    out._hits = r.hits;
  } catch (e) {
    out.innerHTML = `<p class="muted">${esc(e)}</p>`;
  }
}

async function done(msg) {
  const id = fig.id;
  close();
  await reload();
  toast(msg);
  invoke("cache_thumbs", { ids: [id] }).catch(console.warn);
}

/** Görseli (dosya ya da blob) gerekirse küçültüp kapak olarak kaydeder. */
async function saveBlob(blob) {
  const okType = /^image\/(jpeg|png|webp|gif)$/.test(blob.type);
  let dataUrl;
  if (okType && blob.size <= 3 * 1048576) {
    dataUrl = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  } else {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    dataUrl = c.toDataURL("image/jpeg", 0.9);
  }
  await call("save_cover_data", { id: fig.id, dataUrl });
  await done("Kapak kaydedildi");
}

async function useUrl(url) {
  $("#k-results").insertAdjacentHTML("afterbegin", `<p class="muted" id="k-wait">İndiriliyor…</p>`);
  try {
    const low = await invoke("download_cover", { id: fig.id, full: url, thumb: "", page: "" });
    await done(low ? "Kapak kaydedildi (yalnızca küçük boyutu alınabildi)" : "Kapak kaydedildi");
  } catch (e) {
    $("#k-wait")?.remove();
    toast(`İndirilemedi: ${e}`, "error");
  }
}

box.addEventListener("click", async (e) => {
  const t = e.target;
  if (t === box || t.closest("[data-close]")) return close();
  const tb = t.closest("[data-tab]");
  if (tb) return tab(tb.dataset.tab);
  if (t.closest("#k-go")) return search();
  if (t.closest("[data-auto]")) {
    await call("set_cover", { id: fig.id, value: "" });
    return done("Kapak otomatik seçilecek");
  }
  const tile = t.closest("[data-path]");
  if (tile) {
    const p = tile.dataset.path;
    try {
      await invoke("set_cover", { id: fig.id, value: p.split("?v=")[0] });
      return done("Kapak seçildi");
    } catch {
      // arşiv dışındaki görsel (uygulamanın önizlemesi, 3MF küçük resmi): kopyasını kapak yap
      return saveBlob(await (await fetch(imgSrc(p))).blob());
    }
  }
  const hit = t.closest("[data-hit]");
  if (hit) {
    const h = $("#k-results")._hits[Number(hit.dataset.hit)];
    hit.classList.add("busy");
    try {
      const low = await invoke("download_cover", { id: fig.id, full: h.full, thumb: h.thumb, page: h.page });
      return done(low ? "Kapak kaydedildi (yalnızca küçük boyutu alınabildi)" : "Kapak kaydedildi");
    } catch (err) {
      hit.classList.remove("busy");
      toast(`İndirilemedi: ${err}`, "error");
    }
  }
  if (t.closest("#k-pick")) $("#k-file").click();
});

$("#k-query").addEventListener("keydown", (e) => e.key === "Enter" && search());
$("#k-file").addEventListener("change", (e) => e.target.files[0] && saveBlob(e.target.files[0]));

// Sürükle-bırak: dosya ya da (tarayıcıdan) görsel adresi
box.addEventListener("dragover", (e) => {
  e.preventDefault();
  $("#k-drop").classList.add("over");
});
box.addEventListener("dragleave", () => $("#k-drop").classList.remove("over"));
box.addEventListener("drop", (e) => {
  e.preventDefault();
  $("#k-drop").classList.remove("over");
  const file = [...e.dataTransfer.files].find((f) => f.type.startsWith("image/"));
  if (file) return saveBlob(file);
  const url = e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain");
  if (/^https?:\/\//i.test(url)) useUrl(url.trim());
});

document.addEventListener("paste", (e) => {
  if (box.hidden || document.activeElement?.id === "k-query") return;
  const item = [...e.clipboardData.items].find((i) => i.type.startsWith("image/"));
  if (item) return saveBlob(item.getAsFile());
  const text = e.clipboardData.getData("text");
  if (/^https?:\/\//i.test(text)) useUrl(text.trim());
});

document.addEventListener("keydown", (e) => {
  if (!box.hidden && e.key === "Escape") close();
});
