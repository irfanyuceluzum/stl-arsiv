// Türkçe Excel'e uygun CSV (';' ayırıcı ve BOM).
import { save } from "@tauri-apps/plugin-dialog";
import { STATUS, fmtNum, toast } from "./util.js";
import { katAd } from "./rules.js";
import { call } from "./state.js";
import { visible } from "./filters.js";

// = + - @ ile başlayan metin Excel'de formül sayılmasın diye başına ' konur.
const cell = (v) => `"${(typeof v === "string" ? v.replace(/^[=+\-@]/, "'$&") : String(v ?? "")).replace(/"/g, '""')}"`;
export const toCsv = (rows) => "\ufeff" + rows.map((r) => r.map(cell).join(";")).join("\r\n");

export async function saveCsv(name, rows) {
  const path = await save({ title: "Listeyi kaydet", defaultPath: name, filters: [{ name: "CSV", extensions: ["csv"] }] });
  if (!path) return;
  await call("write_text", { path, content: toCsv(rows) });
  toast(`${fmtNum(rows.length - 1)} kayıt kaydedildi`);
}

export function exportList() {
  const rows = [["Ad", "Kategori", "Seri", "Durum", "Favori", "Etiketler", "Boyut (MB)", "Dosya sayısı", "STL", "Lychee", "Chitubox", "Arşiv", "Destekli", "Desteksiz", "Boy (cm)", "Reçine (ml)", "Not", "Konum"]];
  for (const f of visible())
    rows.push([
      f.name,
      katAd(f.kategori),
      f.seri,
      STATUS[f.status].label,
      f.fav ? "Evet" : "",
      f.tags.join(", "),
      fmtNum(f.size / 1048576, 1),
      f.file_count,
      f.types.stl || 0,
      f.types.lys || 0,
      f.types.chitubox || 0,
      f.types.arsiv || 0,
      f.destekli ? "Evet" : "",
      f.desteksiz ? "Evet" : "",
      f.h ? fmtNum(f.h / 10, 1) : "",
      f.ml ? fmtNum(f.ml, 0) : "",
      f.notes,
      f.rel,
    ]);
  return saveCsv("stl-arsivi.csv", rows);
}
