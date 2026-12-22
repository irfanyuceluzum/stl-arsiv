// Görseli olmayan ama STL'si olan figürler için önizleme çizimi. Küçük figürler kendiliğinden,
// büyükler "Eksik önizlemeleri çiz" ile (yavaş disklerde yüzlerce MB okumak gerekebilir).
import { invoke } from "@tauri-apps/api/core";
import { $, fmtNum } from "./util.js";
import { S, byId, emit, on, online, setProgress } from "./state.js";
import { summaryText } from "./filters.js";
import { loadFigure, renderPreview } from "./viewer.js";

const AUTO_LIMIT = 60 * 1048576;
let running = false;
let stop = false;
const failed = new Set();

export const needsPreview = (f) => online(f) && f.stl_count > 0 && !f.images.length && !failed.has(f.id);
export const forgetFailures = () => failed.clear();

/** Önizlemeyi kaydeder ve kartı günceller. Kullanıcının seçtiği kapak her zaman önde kalır. */
export async function storePreview(id, dataUrl) {
  const path = await invoke("save_preview", { id, dataUrl });
  const f = byId(id);
  if (!f) return;
  const own = new RegExp(`[\\\\/]thumbs[\\\\/]${id}\\.png(\\?|$)`);
  const rest = f.images.filter((i) => !own.test(i));
  rest.splice(f.cover ? 1 : 0, 0, path);
  Object.assign(f, { has_preview: true, images: rest, thumb: null });
  emit("card", f);
  if (f.cover) invoke("cache_thumbs", { ids: [id] }).catch(console.warn);
}

async function draw(f) {
  const files = f.tek ? [] : (await invoke("get_figure", { id: f.id })).files;
  const geo = await loadFigure(f, files, { butce: 400 * 1048576, ucgen: 1_500_000 });
  if (!geo) return;
  const url = renderPreview(geo);
  geo.dispose();
  await storePreview(f.id, url);
}

export async function queuePreviews(all = false) {
  if (running || S.scanning) return;
  running = true;
  stop = false;
  const bar = $("#preview-bar");
  let drew = false;
  try {
    while (!stop && !S.scanning) {
      const todo = S.figs.filter((f) => needsPreview(f) && (all || f.stl_size <= AUTO_LIMIT));
      if (!todo.length) break;
      const f = todo[0];
      drew = true;
      if (all) {
        bar.hidden = false;
        $("#preview-text").textContent = `Önizleme çiziliyor: ${f.name} (${fmtNum(todo.length)} kaldı)`;
      } else setProgress(`Önizleme çiziliyor: ${f.name}`);
      try {
        await draw(f);
      } catch (e) {
        console.warn("önizleme", f.rel, e);
        failed.add(f.id);
      }
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    running = false;
    bar.hidden = true;
    if (drew && !S.scanning) setProgress(summaryText());
    emit("counts");
  }
}

$("#preview-stop").addEventListener("click", () => (stop = true));
on("data", () => queuePreviews());
