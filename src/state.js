// Uygulama durumu, arka uç çağrıları ve görünümler arası olaylar.
// Görünümler birbirini çağırmaz: emit("data") tüm ekranı, emit("card", f) tek kartı yeniler.
import { invoke } from "@tauri-apps/api/core";
import { $, toast } from "./util.js";
import { ayarlar } from "./rules.js";

export const S = {
  figs: [],
  folders: [],
  sales: [],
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

const VIEW_KEY = "stl-arsiv:gorunum";
try {
  const v = JSON.parse(localStorage.getItem(VIEW_KEY) || "{}");
  if (v.shelf) S.shelf = v.shelf;
  if (v.sort) S.sort = v.sort;
} catch {}
export const saveView = () => {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ shelf: S.shelf, sort: S.sort }));
  } catch {}
};

// ---------------- Olaylar ----------------

const handlers = {};
export const on = (name, fn) => (handlers[name] ||= []).push(fn);
export const emit = (name, arg) => (handlers[name] || []).forEach((fn) => fn(arg));

// ---------------- Arka uç ----------------

export const byId = (id) => S.figs.find((f) => f.id === id);
export const folderOf = (f) => S.folders.find((x) => x.id === f.folder_id);
/** Figürün dosyalarına şu an ulaşılabiliyor mu (disk takılı ve kayıt yerinde). */
export const online = (f) => !f.missing && !!folderOf(f)?.reachable;

/** Şu an açılabilecek görseller: disk takılı değilse o diskteki yollar hiç denenmez. */
export function usableImages(f) {
  const root = folderOf(f);
  return root?.reachable === false ? f.images.filter((p) => !p.startsWith(root.path)) : f.images;
}

export async function call(cmd, args) {
  try {
    return await invoke(cmd, args);
  } catch (e) {
    console.error(cmd, e);
    toast(`Hata: ${e}`, "error");
    throw e;
  }
}

export async function loadData() {
  [S.folders, S.figs, S.sales] = await Promise.all([call("list_folders"), call("list_figures"), call("list_sales")]);
  for (const id of [...S.selected]) if (!byId(id)) S.selected.delete(id);
}

export async function reload() {
  await loadData();
  emit("data");
}

export async function loadSettings() {
  S.print = ayarlar((await call("get_setting", { key: "print" })) || {});
}

export async function savePrint(patch) {
  const next = { ...((await call("get_setting", { key: "print" })) || {}), ...patch };
  await call("set_setting", { key: "print", value: next });
  S.print = ayarlar(next);
}

export async function toggleFav(ids) {
  const fav = !ids.every((id) => byId(id)?.fav);
  await call("set_fav", { ids, fav });
  for (const id of ids) {
    const f = byId(id);
    if (!f) continue;
    f.fav = fav;
    emit("card", f);
  }
  emit("counts");
}

export function setProgress(t) {
  $("#progress").textContent = t;
}
