// Raf, filtre, arama ve sıralama: ekranda hangi kayıtların görüneceği.
import { S } from "./state.js";
import { katAd } from "./rules.js";
import { STATUS, fmtNum, fmtSize, trCompare, trLower } from "./util.js";

const LAST = "\uffff"; // serisi olmayanlar sona

export const hasImage = (f) => f.images.length > 0;
export const onlyArchive = (f) => f.types.arsiv && !["stl", "lys", "chitubox", "dilim", "3mf", "obj"].some((t) => f.types[t]);

export const FILTERS = [
  { key: "gorselli", label: "Görseli olan", test: hasImage, not: "gorselsiz" },
  { key: "gorselsiz", label: "Görseli olmayan", test: (f) => !hasImage(f), not: "gorselli" },
  { key: "destekli", label: "Destekli dosyası var", test: (f) => f.destekli },
  { key: "desteksiz", label: "Desteksiz dosyası var", test: (f) => f.desteksiz },
  { key: "arsiv", label: "Sadece arşiv (açılmamış)", test: onlyArchive },
  { key: "notlu", label: "Notu olan", test: (f) => !!f.notes },
];

function shelfFilter(f) {
  const [kind, ...rest] = S.shelf.split(":");
  const v = rest.join(":");
  if (kind === "kayip") return f.missing;
  if (f.missing) return false;
  switch (kind) {
    case "tum":
      return !f.parca;
    case "favori":
      return f.fav;
    case "kat":
      return f.kategori === v;
    case "seri": {
      const [k, s] = v.split("\u0001");
      return f.kategori === k && f.seri === s;
    }
    case "durum":
      return !f.parca && f.status === v;
    case "etiket":
      return f.tags.includes(v);
    case "klasor":
      return f.folder_id === Number(v);
  }
  return true;
}

export function visible() {
  const words = trLower(S.q).trim().split(/\s+/).filter(Boolean);
  const list = S.figs.filter((f) => {
    if (!shelfFilter(f)) return false;
    for (const k of S.filters) if (!FILTERS.find((x) => x.key === k).test(f)) return false;
    if (words.length) {
      const hay = trLower([f.name, f.seri, f.kategori, katAd(f.kategori), f.notes, f.tags.join(" "), STATUS[f.status]?.label].join(" "));
      if (!words.every((w) => hay.includes(w)) && !(S.fileHits && S.fileHits.has(f.id))) return false;
    }
    return true;
  });
  const cmp = {
    name: (a, b) => trCompare(a.seri || LAST, b.seri || LAST) || trCompare(a.name, b.name),
    recent: (a, b) => b.mtime - a.mtime,
    size: (a, b) => b.size - a.size,
    status: (a, b) => STATUS[b.status].order - STATUS[a.status].order || trCompare(a.name, b.name),
    added: (a, b) => b.id - a.id,
  }[S.sort];
  return list.sort(cmp);
}

export const summaryText = () => {
  const real = S.figs.filter((f) => !f.missing && !f.parca);
  return `${fmtNum(real.length)} figür, ${fmtSize(real.reduce((t, f) => t + f.size, 0))}`;
};
