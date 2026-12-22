// Başlangıç: modülleri bağlar, genel düğmeleri ve kısayolları kurar.
import { confirm } from "@tauri-apps/plugin-dialog";
import { $ } from "./util.js";
import { S, call, loadSettings, reload, setProgress } from "./state.js";
import { addFolders, rescan, watchFolders } from "./scan.js";
import { queuePreviews } from "./previews.js";
import { closeDetail, detailId } from "./detail.js";
import { refreshInboxCount } from "./inbox.js";
import { openSettings } from "./settings.js";
import { exportList } from "./csv.js";
import "./sidebar.js";
import "./grid.js";
import "./cover.js";
import "./stats.js";
import "./duplicates.js";

$("#add-folder").addEventListener("click", addFolders);
$("#empty-add").addEventListener("click", addFolders);
$("#rescan").addEventListener("click", () => rescan());
$("#btn-previews").addEventListener("click", () => queuePreviews(true));
$("#btn-csv").addEventListener("click", exportList);
$("#btn-settings").addEventListener("click", () => openSettings());
$("#forget-missing").addEventListener("click", async () => {
  const n = S.figs.filter((f) => f.missing).length;
  const ok = await confirm(`Bulunamayan ${n} kayıt arşivden silinsin mi? (Durum, not ve etiketleri de silinir; satış kayıtları kalır.)`, {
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

(async () => {
  await loadSettings();
  await reload();
  refreshInboxCount();
  setInterval(() => {
    if (document.hidden) return;
    refreshInboxCount();
    watchFolders().catch(console.warn);
  }, 30_000);
  if (S.folders.length) rescan({ quiet: true });
  else setProgress("Başlamak için arşiv klasörünü ekle.");
})();
