// Tam ekran 3D görüntüleyici penceresi.
import { invoke } from "@tauri-apps/api/core";
import { $, toast } from "./util.js";
import { storePreview } from "./previews.js";
import { Viewer, loadFigure } from "./viewer.js";

let viewer = null;
let viewerFig = null;

export async function open3d(f, files) {
  const ov = $("#viewer");
  ov.hidden = false;
  $("#v-title").textContent = f.name;
  $("#v-msg").textContent = "Yükleniyor…";
  viewerFig = f.id;
  if (!viewer) viewer = new Viewer($("#v-canvas"));
  try {
    files ||= (await invoke("get_figure", { id: f.id })).files;
    const geo = await loadFigure(f, files, { durum: (t) => ($("#v-msg").textContent = t), iptal: () => viewerFig !== f.id });
    if (!geo || viewerFig !== f.id) return;
    viewer.show(geo);
    const u = geo.userData;
    $("#v-msg").textContent = `${u.parca} parça${u.seyreltme > 1 ? `, görüntü için seyreltildi (1/${u.seyreltme})` : ""}`;
  } catch (e) {
    $("#v-msg").textContent = String(e.message || e);
  }
}

export function close3d() {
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
  await storePreview(viewerFig, viewer.snapshot());
  toast("Önizleme kaydedildi");
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#viewer").hidden) close3d();
});
