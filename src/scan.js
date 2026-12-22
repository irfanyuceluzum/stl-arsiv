// Klasör ekleme ve tarama; tarama bitince kartların çevrimdışı kopyaları tazelenir.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { message, open } from "@tauri-apps/plugin-dialog";
import { $, fmtNum } from "./util.js";
import { S, byId, call, emit, loadData, loadSettings, reload, setProgress } from "./state.js";
import { forgetFailures } from "./previews.js";

const folderName = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;

/** `quiet`: ulaşılamayan disk için pencere açma, yalnızca durum çubuğunda söyle. */
export async function rescan({ quiet = false } = {}) {
  if (!S.folders.length || S.scanning) return;
  S.scanning = true;
  $("#rescan").disabled = true;
  setProgress("Taranıyor…");
  let s = null;
  try {
    s = await call("scan_all");
  } catch {
    setProgress("Tarama yarıda kaldı.");
  } finally {
    S.scanning = false;
    $("#rescan").disabled = false;
  }
  forgetFailures();
  await loadSettings();
  await reload();
  if (!s) return;
  setProgress(summary(s));
  invoke("cache_thumbs", { ids: null }).catch((e) => console.warn("kart görselleri", e));
  if (s.unreachable.length && !quiet) {
    await message(
      `Şu klasörlere ulaşılamadı:\n\n${s.unreachable.join("\n")}\n\nDisk takılı değilse takman yeterli; arşiv kendiliğinden taranır. Disk takılıysa Sistem Ayarları → Gizlilik ve Güvenlik → Dosyalar ve Klasörler bölümünden STL Arşivi'ne izin ver. Disk başka bir adla bağlandıysa kenar çubuğunda klasörün yanındaki "bul" ile yerini göster.`,
      { title: "Klasöre ulaşılamadı", kind: "warning" }
    );
  }
}

function summary(s) {
  if (s.unreachable.length === S.folders.length) return `${s.unreachable.map(folderName).join(", ")} takılı değil; arşiv çevrimdışı gösteriliyor.`;
  const parts = [`${fmtNum(s.total)} kayıt`];
  if (s.added) parts.push(`${fmtNum(s.added)} yeni`);
  if (s.moved) parts.push(`${s.moved} taşınmış kayıt eşleşti`);
  if (s.missing) parts.push(`${s.missing} kayıp`);
  if (s.imported) parts.push(`eski arşivden ${s.imported} kayıt aktarıldı`);
  if (s.unreachable.length) parts.push(`${s.unreachable.map(folderName).join(", ")} takılı değil`);
  return "Tarama bitti: " + parts.join(", ");
}

export async function addFolders() {
  const picked = await open({ directory: true, multiple: true, title: "Arşiv klasörü seç (ör. harici disk)" });
  if (!picked) return;
  for (const path of [].concat(picked)) await call("add_folder", { path });
  await reload();
  await rescan();
}

/** Disk sonradan takıldıysa kendiliğinden tarar. */
export async function watchFolders() {
  if (S.scanning) return;
  const now = await invoke("list_folders");
  const was = new Map(S.folders.map((f) => [f.id, f.reachable]));
  if (!now.some((f) => was.get(f.id) !== f.reachable)) return;
  const plugged = now.some((f) => f.reachable && !was.get(f.id));
  S.folders = now;
  if (plugged) return rescan({ quiet: true });
  emit("data");
}

listen("scan-progress", ({ payload: { found, folder, current } }) => {
  setProgress(`Taranıyor: ${folderName(folder)} — ${fmtNum(found)} kayıt${current ? " · " + current : ""}`);
});

listen("scan-batch", async () => {
  if (!S.scanning) return;
  await loadData();
  emit("counts");
  emit("view");
});

listen("thumb-ready", ({ payload: { id, thumb } }) => {
  const f = byId(id);
  if (!f) return;
  f.thumb = thumb;
  emit("card", f);
});
