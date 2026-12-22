import { convertFileSrc } from "@tauri-apps/api/core";

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const trLower = (s) => String(s ?? "").toLocaleLowerCase("tr");
export const trCompare = (a, b) => String(a).localeCompare(String(b), "tr", { numeric: true, sensitivity: "base" });

export const fmtNum = (x, d = 0) => Number(x || 0).toLocaleString("tr-TR", { minimumFractionDigits: d, maximumFractionDigits: d });
export function fmtSize(b) {
  if (b >= 1 << 30) return fmtNum(b / (1 << 30), 1) + " GB";
  if (b >= 1 << 20) return fmtNum(b / (1 << 20), b >= 100 << 20 ? 0 : 1) + " MB";
  return fmtNum(Math.max(1, Math.ceil(b / 1024))) + " KB";
}
export const fmtDate = (sec) => (sec ? new Date(sec * 1000).toLocaleDateString("tr-TR") : "");

/** Diskteki dosya yolunu (isteğe bağlı ?v= ile) ya da http adresini <img> kaynağına çevirir. */
export function imgSrc(p) {
  if (!p) return "";
  if (/^(https?|data):/i.test(p)) return p;
  const [path, q] = p.split("?v=");
  return convertFileSrc(path) + (q ? `?v=${q}` : "");
}

export const STATUSES = [
  { key: "yeni", label: "Yeni", color: "#8a93a3" },
  { key: "basilacak", label: "Basılacak", color: "#e89a0c" },
  { key: "basiliyor", label: "Basılıyor", color: "#3b82f6" },
  { key: "basildi", label: "Basıldı", color: "#4e8aa0" },
  { key: "boyandi", label: "Boyandı", color: "#a0663e" },
  { key: "satista", label: "Satışta", color: "#3f9d5a" },
  { key: "satildi", label: "Satıldı", color: "#d14b4b" },
];
export const STATUS = Object.fromEntries(STATUSES.map((s, i) => [s.key, { ...s, order: i }]));

export const TYPE_LABEL = {
  stl: "STL",
  obj: "OBJ",
  "3mf": "3MF",
  lys: "Lychee",
  chitubox: "Chitubox",
  dilim: "Dilimlenmiş",
  arsiv: "Arşiv",
  gorsel: "Görsel",
  diger3d: "Diğer 3D",
  diger: "Diğer",
};

export const IS_MAC = globalThis.navigator?.platform?.startsWith("Mac") ?? false;
export const BIN = IS_MAC ? "Çöp Sepeti'ne" : "Geri Dönüşüm Kutusu'na";
/** ₺ tutarı; küsurat yalnızca varsa. */
export const fmtTl = (x) => `${x < 0 ? "−" : ""}${fmtNum(Math.abs(x), Number.isInteger(Math.round(x * 100) / 100) ? 0 : 2)} ₺`;

let toastTimer;
export function toast(msg, kind = "") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = "toast"), kind === "error" ? 6000 : 3000);
}

export const debounce = (fn, ms) => {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
};
