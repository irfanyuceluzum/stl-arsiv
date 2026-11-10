import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, confirm, message } from "@tauri-apps/plugin-dialog";
import { Viewer, parseStl, renderThumbnail } from "./viewer.js";

const STATUSES = [
  { key: "yeni", label: "Yeni", color: "#8a93a3" },
  { key: "basilacak", label: "Basılacak", color: "#3b82f6" },
  { key: "basiliyor", label: "Basılıyor", color: "#f59e0b" },
  { key: "basildi", label: "Basıldı", color: "#10b981" },
  { key: "boyandi", label: "Boyandı", color: "#a855f7" },
  { key: "satildi", label: "Satıldı", color: "#ef4444" },
];
const STATUS = Object.fromEntries(STATUSES.map((s, i) => [s.key, { ...s, order: i }]));

const state = {
  models: [],
  folders: [],
  filter: { status: null, tag: null, folder: null, missing: false },
  q: "",
  sort: "added",
  scanning: false,
  selected: new Set(),
  lastClicked: null,
};

const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtSize = (b) =>
  b > 1 << 30 ? (b / (1 << 30)).toFixed(1) + " GB" : b > 1 << 20 ? (b / (1 << 20)).toFixed(1) + " MB" : Math.ceil(b / 1024) + " KB";
const fmtDim = (m) =>
  !m.measured ? "Ölçülüyor…" : [m.dx, m.dy, m.dz].map((v) => (v >= 100 ? v.toFixed(0) : v.toFixed(1))).join(" × ") + " mm";
const fmtNum = (n) => n.toLocaleString("tr-TR");
const thumbUrl = (m) => (m.thumb ? `${convertFileSrc(m.thumb)}?v=${m.thumb_ver}` : null);
const byId = (id) => state.models.find((m) => m.id === id);

async function call(cmd, args) {
  try {
    return await invoke(cmd, args);
  } catch (e) {
    console.error(cmd, e);
    setProgress(`Hata: ${e}`);
    throw e;
  }
}

// ---------------- Veri ----------------

async function reload() {
  [state.folders, state.models] = await Promise.all([call("list_folders"), call("list_models")]);
  for (const id of [...state.selected]) if (!byId(id)) state.selected.delete(id);
  renderAll();
  queueThumbnails();
}

async function rescan() {
  if (!state.folders.length || state.scanning) return;
  state.scanning = true;
  $("#rescan").disabled = true;
  setProgress("Taranıyor…");
  let s;
  try {
    s = await call("scan_all");
    const parts = [`${fmtNum(s.total)} model`];
    if (s.added) parts.push(`${s.added} yeni`);
    if (s.updated) parts.push(`${s.updated} güncellendi`);
    if (s.moved) parts.push(`${s.moved} taşınmış bulundu`);
    if (s.missing) parts.push(`${s.missing} kayıp`);
    setProgress("Tarama bitti: " + parts.join(", "));
  } finally {
    state.scanning = false;
    $("#rescan").disabled = false;
  }
  await reload();
  if (s?.unreachable?.length) {
    await message(
      `Şu klasörlere ulaşılamadı:\n\n${s.unreachable.join("\n")}\n\nDisk takılı değilse takıp "Yeniden tara"ya bas. Takılıysa Sistem Ayarları → Gizlilik ve Güvenlik → Dosyalar ve Klasörler bölümünden STL Arşivi'ne izin ver. Bu klasörlerdeki modellerin durum, etiket ve notları korunuyor.`,
      { title: "Klasöre ulaşılamadı", kind: "warning" }
    );
  }
}

async function addFolders() {
  const picked = await open({ directory: true, multiple: true, title: "STL klasörü seç" });
  if (!picked) return;
  for (const p of [].concat(picked)) await call("add_folder", { path: p });
  await reload();
  await rescan();
}

listen("scan-progress", (e) => {
  const { found, folder, current } = e.payload;
  const name = folder.split(/[\\/]/).filter(Boolean).pop();
  setProgress(`Taranıyor: ${name} — ${fmtNum(found)} STL bulundu${current ? " · " + current : ""}`);
});

// Tarama sürerken bulunan modelleri arayüze ekle.
listen("scan-batch", async () => {
  if (!state.scanning) return;
  [state.folders, state.models] = await Promise.all([invoke("list_folders"), invoke("list_models")]);
  renderSidebar();
  renderGrid();
});

function setProgress(t) {
  $("#progress").textContent = t;
}

// ---------------- Küçük resim kuyruğu ----------------

let thumbRunning = false;
const thumbFailed = new Set();

async function queueThumbnails() {
  // Tarama sürerken diski ikinci kez okuyarak yavaşlatma; tarama bitince reload() yeniden çağırır.
  if (thumbRunning || state.scanning) return;
  thumbRunning = true;
  try {
    while (!state.scanning) {
      const todo = state.models.filter((m) => (!m.thumb || !m.measured) && !m.missing && !thumbFailed.has(m.id));
      if (!todo.length) break;
      const m = todo[0];
      setProgress(`Önizleme oluşturuluyor: ${m.name} (${fmtNum(todo.length)} kaldı)`);
      try {
        const buf = await invoke("read_stl", { id: m.id });
        const geo = parseStl(buf);
        await saveDims(m, geo);
        const url = renderThumbnail(geo);
        geo.dispose();
        const t = await invoke("save_thumbnail", { id: m.id, dataUrl: url });
        // reload() bu arada listeyi yenilemiş olabilir: güncel nesneyi de güncelle.
        for (const x of new Set([m, byId(m.id)])) if (x) Object.assign(x, { thumb: t.path, thumb_ver: t.ver });
        updateCard(byId(m.id) || m);
      } catch (e) {
        console.warn("önizleme başarısız", m.path, e);
        thumbFailed.add(m.id);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    if (!state.scanning) setProgress(`${fmtNum(state.models.length)} model`);
  } finally {
    thumbRunning = false;
  }
}

async function saveDims(m, geo) {
  if (m.measured) return;
  const dims = geo.userData.dims;
  await invoke("save_dims", { id: m.id, dims });
  for (const x of new Set([m, byId(m.id)])) if (x) Object.assign(x, dims, { measured: true });
}

function updateCard(m) {
  const card = document.querySelector(`.card[data-id="${m.id}"]`);
  if (!card) return;
  if (m.thumb) card.querySelector(".thumb").innerHTML = `<img src="${thumbUrl(m)}" alt="" />`;
  if (!m.missing) card.querySelector(".sub").textContent = fmtDim(m);
}

// ---------------- Filtre / sıralama ----------------

function filtered() {
  const f = state.filter;
  const q = state.q.trim().toLocaleLowerCase("tr");
  let list = state.models.filter((m) => {
    if (f.missing && !m.missing) return false;
    if (f.status && m.status !== f.status) return false;
    if (f.tag && !m.tags.includes(f.tag)) return false;
    if (f.folder && m.folder_id !== f.folder) return false;
    if (q) {
      const hay = (m.name + " " + m.tags.join(" ") + " " + m.notes).toLocaleLowerCase("tr");
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  const cmp = {
    added: (a, b) => b.id - a.id,
    name: (a, b) => a.name.localeCompare(b.name, "tr", { numeric: true }),
    mtime: (a, b) => b.mtime - a.mtime,
    size: (a, b) => b.size - a.size,
    status: (a, b) => STATUS[a.status].order - STATUS[b.status].order || a.name.localeCompare(b.name, "tr"),
  }[state.sort];
  return list.sort(cmp);
}

// ---------------- Çizim ----------------

function renderAll() {
  renderSidebar();
  renderGrid();
  renderDetail();
}

function navItem({ label, count, active, color, action, value, extra = "" }) {
  const dot = color ? `<span class="dot" style="background:${color}"></span>` : "";
  return `<li class="${active ? "active" : ""}" data-action="${action}" data-value="${esc(value ?? "")}">
    ${dot}<span class="label">${esc(label)}</span><span class="cnt">${count}</span>${extra}</li>`;
}

function renderSidebar() {
  const f = state.filter;
  const all = state.models;
  const counts = {};
  for (const m of all) counts[m.status] = (counts[m.status] || 0) + 1;
  const missing = all.filter((m) => m.missing).length;

  $("#status-list").innerHTML =
    navItem({ label: "Tümü", count: all.length, active: !f.status && !f.missing, action: "status", value: "" }) +
    STATUSES.map((s) =>
      navItem({ label: s.label, count: counts[s.key] || 0, active: f.status === s.key, color: s.color, action: "status", value: s.key })
    ).join("") +
    (missing ? navItem({ label: "Kayıp dosyalar", count: missing, active: f.missing, color: "#64748b", action: "missing" }) : "");

  const tagCounts = new Map();
  for (const m of all) for (const t of m.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
  const tags = [...tagCounts].sort((a, b) => a[0].localeCompare(b[0], "tr"));
  $("#tag-list").innerHTML = tags.length
    ? tags.map(([t, c]) => navItem({ label: "# " + t, count: c, active: f.tag === t, action: "tag", value: t })).join("")
    : `<li class="hint">Modellere etiket ekleyince burada görünür.</li>`;

  $("#folder-list").innerHTML = state.folders.length
    ? state.folders
        .map((fo) =>
          navItem({
            label: fo.path.split(/[\\/]/).filter(Boolean).pop() || fo.path,
            count: fo.count,
            active: f.folder === fo.id,
            action: "folder",
            value: fo.id,
            extra: `<button class="x" data-remove-folder="${fo.id}" title="Klasörü arşivden çıkar">×</button>`,
          }).replace("<li ", `<li title="${esc(fo.path)}" `)
        )
        .join("")
    : `<li class="hint">Henüz klasör eklenmedi.</li>`;
}

function renderGrid() {
  const list = filtered();
  $("#count").textContent = `${fmtNum(list.length)} / ${fmtNum(state.models.length)}`;
  $("#empty").classList.toggle("hidden", state.models.length > 0);
  $("#forget-missing").classList.toggle("hidden", !state.filter.missing);
  $("#grid").innerHTML = list
    .map((m) => {
      const s = STATUS[m.status];
      const img = m.thumb ? `<img src="${thumbUrl(m)}" alt="" loading="lazy" />` : `<div class="ph">STL</div>`;
      return `<div class="card ${state.selected.has(m.id) ? "sel" : ""} ${m.missing ? "missing" : ""}" data-id="${m.id}">
        <div class="thumb">${img}</div>
        <span class="pill" style="--c:${s.color}">${s.label}</span>
        <div class="meta">
          <div class="name" title="${esc(m.name)}">${esc(m.name)}</div>
          <div class="sub">${m.missing ? "Dosya bulunamadı" : fmtDim(m)}</div>
        </div>
      </div>`;
    })
    .join("");
}

// ---- Detay paneli ----

let viewer = null;
let viewerModelId = null;
let viewerToken = 0;

function renderDetail() {
  const panel = $("#detail");
  const ids = [...state.selected];
  if (!ids.length) {
    panel.classList.add("hidden");
    if (viewer) {
      viewer.dispose();
      viewer = null;
      viewerModelId = null;
    }
    panel.innerHTML = "";
    return;
  }
  panel.classList.remove("hidden");

  if (ids.length > 1) {
    if (viewer) {
      viewer.dispose();
      viewer = null;
      viewerModelId = null;
    }
    panel.innerHTML = `
      <div class="d-head"><h2>${ids.length} model seçili</h2><button class="icon-btn" data-act="close">×</button></div>
      <div class="d-body">
        <h4>Durumu değiştir</h4>
        ${statusButtons(null)}
        <h4>Etiket ekle</h4>
        ${tagInput()}
        <p class="muted small">İpucu: ⌘/Ctrl + tık ile seçime ekle, Shift + tık ile aralık seç.</p>
      </div>`;
    return;
  }

  const m = byId(ids[0]);
  if (!panel.querySelector(".viewer") || viewerModelId === null) {
    panel.innerHTML = `
      <div class="d-head"><h2 class="d-title"></h2><button class="icon-btn" data-act="close">×</button></div>
      <div class="viewer"><div class="viewer-msg"></div></div>
      <div class="d-body"></div>`;
    viewer = new Viewer(panel.querySelector(".viewer"));
    viewerModelId = -1;
  }
  panel.querySelector(".d-title").textContent = m.name;
  panel.querySelector(".d-title").title = m.name;

  if (viewerModelId !== m.id) {
    viewerModelId = m.id;
    loadIntoViewer(m);
  }

  panel.querySelector(".d-body").innerHTML = `
    <div class="actions">
      <button class="btn primary" data-act="open" ${m.missing ? "disabled" : ""}>Dilimleyicide aç</button>
      <button class="btn" data-act="reveal" ${m.missing ? "disabled" : ""}>${navigator.platform.startsWith("Mac") ? "Finder'da göster" : "Klasörde göster"}</button>
    </div>

    <h4>Durum <span class="muted small">${m.status_at ? "· " + esc(m.status_at) : ""}</span></h4>
    ${statusButtons(m.status)}
    <details class="log"><summary>Geçmiş</summary><ul id="log-list"><li class="muted">Yükleniyor…</li></ul></details>

    <h4>Etiketler</h4>
    <div class="chips">${m.tags.map((t) => `<span class="chip">${esc(t)}<button data-untag="${esc(t)}">×</button></span>`).join("")}</div>
    ${tagInput()}

    <h4>Notlar</h4>
    <textarea id="notes" rows="4" placeholder="Filament, renk, fiyat, müşteri…">${esc(m.notes)}</textarea>

    <h4>Bilgi</h4>
    <table class="info">
      <tr><td>Boyut</td><td>${fmtDim(m)}</td></tr>
      <tr><td>Üçgen</td><td>${fmtNum(m.triangles)}</td></tr>
      <tr><td>Dosya</td><td>${fmtSize(m.size)}</td></tr>
      <tr><td>Eklendi</td><td>${esc(m.added_at)}</td></tr>
      <tr><td>Konum</td><td class="path">${esc(m.path)}</td></tr>
    </table>`;

  call("status_log", { id: m.id }).then((log) => {
    const ul = document.getElementById("log-list");
    if (!ul) return;
    ul.innerHTML = log.length
      ? log.map((l) => `<li><span class="dot" style="background:${STATUS[l.status]?.color}"></span>${STATUS[l.status]?.label ?? l.status} <span class="muted">${esc(l.at)}</span></li>`).join("")
      : `<li class="muted">Henüz durum değişikliği yok.</li>`;
  });
}

function statusButtons(current) {
  return `<div class="steps">${STATUSES.map(
    (s) => `<button class="step ${current === s.key ? "on" : ""}" style="--c:${s.color}" data-status="${s.key}">${s.label}</button>`
  ).join("")}</div>`;
}

function tagInput() {
  const all = [...new Set(state.models.flatMap((m) => m.tags))].sort((a, b) => a.localeCompare(b, "tr"));
  return `<input id="tag-input" list="tag-options" placeholder="Etiket yaz, Enter'a bas" autocomplete="off" />
    <datalist id="tag-options">${all.map((t) => `<option value="${esc(t)}">`).join("")}</datalist>`;
}

async function loadIntoViewer(m) {
  const token = ++viewerToken;
  const msg = $("#detail .viewer-msg");
  viewer.clear();
  if (m.missing) {
    msg.textContent = "Dosya bulunamadı";
    return;
  }
  msg.textContent = "Yükleniyor…";
  try {
    const buf = await invoke("read_stl", { id: m.id });
    if (token !== viewerToken || !viewer) return;
    const geo = parseStl(buf);
    viewer.show(geo);
    msg.textContent = "";
    if (!m.measured) {
      await saveDims(m, geo);
      updateCard(byId(m.id) || m);
      if (viewerModelId === m.id) renderDetail();
    }
  } catch (e) {
    if (token === viewerToken) msg.textContent = "Model açılamadı";
  }
}

// ---------------- Olaylar ----------------

$("#sidebar").addEventListener("click", async (e) => {
  const rm = e.target.closest("[data-remove-folder]");
  if (rm) {
    e.stopPropagation();
    const fo = state.folders.find((f) => f.id === Number(rm.dataset.removeFolder));
    const ok = await confirm(
      `"${fo.path}" klasörü arşivden çıkarılsın mı?\n\nDosyalar silinmez; ama bu klasördeki ${fo.count} modelin durum, etiket ve notları arşivden kaldırılır.`,
      { title: "Klasörü çıkar", kind: "warning", okLabel: "Çıkar", cancelLabel: "Vazgeç" }
    );
    if (!ok) return;
    if (state.filter.folder === fo.id) state.filter.folder = null;
    await call("remove_folder", { id: fo.id });
    return reload();
  }
  const li = e.target.closest("li[data-action]");
  if (!li) return;
  const f = state.filter;
  const v = li.dataset.value;
  switch (li.dataset.action) {
    case "status":
      f.missing = false;
      f.status = v || null;
      break;
    case "missing":
      f.missing = !f.missing;
      f.status = null;
      break;
    case "tag":
      f.tag = f.tag === v ? null : v;
      break;
    case "folder":
      f.folder = f.folder === Number(v) ? null : Number(v);
      break;
  }
  renderSidebar();
  renderGrid();
});

$("#grid").addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (!card) return;
  const id = Number(card.dataset.id);
  if (e.metaKey || e.ctrlKey) {
    state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
  } else if (e.shiftKey && state.lastClicked != null) {
    const ids = filtered().map((m) => m.id);
    const [a, b] = [ids.indexOf(state.lastClicked), ids.indexOf(id)].sort((x, y) => x - y);
    if (a >= 0) ids.slice(a, b + 1).forEach((x) => state.selected.add(x));
  } else {
    state.selected = new Set([id]);
  }
  state.lastClicked = id;
  document.querySelectorAll(".card").forEach((c) => c.classList.toggle("sel", state.selected.has(Number(c.dataset.id))));
  renderDetail();
});

$("#grid").addEventListener("dblclick", (e) => {
  const card = e.target.closest(".card");
  if (card) call("open_file", { id: Number(card.dataset.id) });
});

$("#detail").addEventListener("click", async (e) => {
  const ids = [...state.selected];
  const t = e.target;
  if (t.closest("[data-act=close]")) {
    state.selected.clear();
    document.querySelectorAll(".card.sel").forEach((c) => c.classList.remove("sel"));
    return renderDetail();
  }
  if (t.closest("[data-act=open]")) return call("open_file", { id: ids[0] });
  if (t.closest("[data-act=reveal]")) return call("reveal_file", { id: ids[0] });

  const st = t.closest("[data-status]");
  if (st) {
    await call("set_status", { ids, status: st.dataset.status });
    return reload();
  }
  const un = t.closest("[data-untag]");
  if (un) {
    await call("remove_tag", { id: ids[0], name: un.dataset.untag });
    return reload();
  }
});

$("#detail").addEventListener("keydown", async (e) => {
  if (e.target.id === "tag-input" && e.key === "Enter") {
    const name = e.target.value.trim();
    if (!name) return;
    await call("add_tag", { ids: [...state.selected], name });
    await reload();
    document.getElementById("tag-input")?.focus();
  }
});

$("#detail").addEventListener(
  "blur",
  async (e) => {
    if (e.target.id !== "notes") return;
    const m = byId([...state.selected][0]);
    if (!m || m.notes === e.target.value) return;
    m.notes = e.target.value;
    await call("set_notes", { id: m.id, notes: m.notes });
  },
  true
);

$("#search").addEventListener("input", (e) => {
  state.q = e.target.value;
  renderGrid();
});
$("#sort").addEventListener("change", (e) => {
  state.sort = e.target.value;
  renderGrid();
});
$("#add-folder").addEventListener("click", addFolders);
$("#empty-add").addEventListener("click", addFolders);
$("#rescan").addEventListener("click", rescan);
$("#forget-missing").addEventListener("click", async () => {
  const n = state.models.filter((m) => m.missing).length;
  const ok = await confirm(`Bulunamayan ${n} model arşivden silinsin mi? (Durum, etiket ve notları da silinir.)`, {
    title: "Kayıpları temizle",
    kind: "warning",
    okLabel: "Sil",
    cancelLabel: "Vazgeç",
  });
  if (!ok) return;
  await call("forget_missing");
  state.filter.missing = false;
  reload();
});

document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "f") {
    e.preventDefault();
    $("#search").focus();
  }
  if (e.key === "Escape" && document.activeElement?.tagName !== "INPUT" && state.selected.size) {
    state.selected.clear();
    renderGrid();
    renderDetail();
  }
});

// Açılışta: listeyi göster, sonra klasörleri arka planda tazele.
reload().then(() => {
  if (state.folders.length) rescan();
});

