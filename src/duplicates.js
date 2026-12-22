// Kopya dosyalar sayfası: önce olası kopyalar (disk gerekmez), istenirse diskte içerik karşılaştırması.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { confirm } from "@tauri-apps/plugin-dialog";
import { $, BIN, esc, fmtNum, fmtSize, toast } from "./util.js";
import { S, byId, call, folderOf, on, online, reload } from "./state.js";
import { registerPage } from "./grid.js";
import { openDetail } from "./detail.js";
import { rescan } from "./scan.js";

const LIMIT = 200;
const D = { groups: null, verified: false, busy: false, progress: "", deleted: false };

const waste = (gs) => gs.reduce((t, g) => t + g.size * (g.files.length - 1), 0);

async function load(onDisk) {
  if (D.busy) return;
  D.busy = true;
  D.progress = onDisk ? "Dosyalar karşılaştırılıyor…" : "Aranıyor…";
  draw();
  try {
    D.groups = await invoke("find_duplicates", { onDisk });
    D.verified = onDisk;
  } catch (e) {
    if (e !== "iptal") toast(String(e), "error");
    D.groups ||= [];
  } finally {
    D.busy = false;
    draw();
  }
}

function row(gi, f, fi) {
  const fig = byId(f.figure_id);
  const up = fig && online(fig);
  const canDelete = D.verified && up && folderOf(fig).writable;
  return `<li><a href="#" data-dup="open" data-id="${f.figure_id}">${esc(f.figure)}</a><code title="${esc(f.path)}">${esc(f.inner || f.path.split(/[\\/]/).pop())}</code>
    <button class="btn small" data-dup="show" data-g="${gi}" data-f="${fi}" ${up ? "" : "disabled"}>Göster</button>
    ${D.verified ? `<button class="btn small danger" data-dup="delete" data-g="${gi}" data-f="${fi}" ${canDelete ? "" : 'disabled title="Disk salt okunur ya da takılı değil"'}>Sil</button>` : ""}</li>`;
}

function draw() {
  if (S.shelf !== "kopyalar") return;
  $("#count").textContent = "";
  if (!D.groups && !D.busy) return void load(false);
  const gs = D.groups || [];
  const anyOnline = S.folders.some((f) => f.reachable);
  $("#grid").innerHTML = `<div class="dups">
    <div class="st-head"><h2>Kopya dosyalar</h2><span class="spacer"></span>
      ${D.busy ? `<span class="muted" id="dup-progress">${D.progress}</span><button class="btn small" data-dup="cancel">Durdur</button>` : `<button class="btn small primary" data-dup="verify" ${anyOnline ? "" : 'disabled title="Disk takılı değil"'}>Diskte karşılaştır</button>`}</div>
    <p class="note">${
      D.verified
        ? "Bu dosyaların içeriği birebir aynı. Bir kopyayı silmeden önce diğerinin yerinde ve aynı olduğu yeniden denetlenir."
        : "Adı ve boyutu aynı olan dosyalar; kopya olmaları çok olası ama kesin değil. “Diskte karşılaştır” içeriklerine bakar, adı değiştirilmiş kopyaları da bulur ve silmeye izin verir. Büyük arşivde uzun sürebilir."
    }</p>
    ${D.busy && !gs.length ? "" : gs.length ? `<p><b>${fmtNum(gs.length)}</b> grup, fazladan <b>${fmtSize(waste(gs))}</b> yer kaplıyor.${gs.length > LIMIT ? ` En büyük ${LIMIT} grup gösteriliyor.` : ""}</p>` : `<div class="none">Kopya dosya bulunamadı.</div>`}
    ${gs.slice(0, LIMIT).map((g, gi) => `<section class="dup"><h3>${fmtSize(g.size)} <span class="muted">× ${g.files.length}</span></h3><ul>${g.files.map((f, fi) => row(gi, f, fi)).join("")}</ul></section>`).join("")}
  </div>`;
}

async function remove(g, f) {
  const keep = g.files.find((x) => x !== f);
  const ok = await confirm(`Bu kopya ${BIN} taşınsın mı?\n\n${f.path}\n\nŞu kopya kalacak:\n${keep.path}`, { title: "Kopyayı sil", kind: "warning", okLabel: "Sil", cancelLabel: "Vazgeç" });
  if (!ok) return;
  toast("Dosyalar yeniden denetleniyor…");
  await call("delete_duplicate", { id: f.figure_id, inner: f.inner, keepId: keep.figure_id, keepInner: keep.inner });
  g.files.splice(g.files.indexOf(f), 1);
  D.groups = D.groups.filter((x) => x.files.length > 1);
  D.deleted = true;
  draw();
  toast(`Kopya ${BIN} taşındı`);
}

$("#grid").addEventListener("click", (e) => {
  const b = e.target.closest("[data-dup]");
  if (!b) return;
  e.preventDefault();
  const g = D.groups?.[b.dataset.g];
  const f = g?.files[b.dataset.f];
  switch (b.dataset.dup) {
    case "verify":
      return load(true);
    case "cancel":
      return invoke("cancel_duplicates");
    case "open": {
      const id = Number(b.dataset.id);
      if (byId(id)) {
        S.selected = new Set([id]);
        openDetail(id);
      }
      return;
    }
    case "show":
      return call("reveal_file", { id: f.figure_id, inner: f.inner });
    case "delete":
      return remove(g, f);
  }
});

listen("dup-progress", ({ payload: { done, total } }) => {
  D.progress = `Karşılaştırılıyor: ${fmtSize(done)} / ${fmtSize(total)}`;
  const el = document.getElementById("dup-progress");
  if (el) el.textContent = D.progress;
});

on("leave", (shelf) => {
  if (shelf !== "kopyalar") return;
  if (!D.busy) D.groups = null;
  if (!D.deleted) return;
  D.deleted = false;
  setTimeout(() => (S.scanning ? reload() : rescan({ quiet: true })), 0);
});

registerPage("kopyalar", draw);
