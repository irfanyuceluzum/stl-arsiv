// Kenar çubuğu: raflar, seriler, durumlar, etiketler, klasörler.
import { confirm, open } from "@tauri-apps/plugin-dialog";
import { $, STATUSES, esc, fmtNum, trCompare } from "./util.js";
import { PARCA_KAT, katAd, katSira } from "./rules.js";
import { S, call, emit, on, reload, saveView } from "./state.js";
import { rescan } from "./scan.js";

function navItem({ key, label, count, color, sub = false, extra = "", title = "" }) {
  const dot = color ? `<span class="dot" style="background:${color}"></span>` : "";
  return `<li class="${S.shelf === key ? "active" : ""}${sub ? " sub" : ""}" data-shelf="${esc(key)}" title="${esc(title)}">
    ${dot}<span class="label">${esc(label)}</span><span class="cnt">${count}</span>${extra}</li>`;
}

export function renderSidebar() {
  const live = S.figs.filter((f) => !f.missing);
  const figs = live.filter((f) => !f.parca);
  let h = navItem({ key: "tum", label: "Tüm figürler", count: fmtNum(figs.length) });
  h += navItem({
    key: "gelen",
    label: "Gelen kutusu",
    count: S.inboxCount || "",
    extra: S.inboxCount ? '<span class="dot amber"></span>' : "",
    title: "İndirilenler klasöründeki yeni model dosyaları",
  });
  h += navItem({ key: "istatistik", label: "Satış ve istatistik", count: S.sales.length || "" });
  h += navItem({ key: "kopyalar", label: "Kopya dosyalar", count: "" });
  const favs = live.filter((f) => f.fav).length;
  if (favs) h += navItem({ key: "favori", label: "★ Favoriler", count: favs });
  const missing = S.figs.filter((f) => f.missing).length;
  if (missing) h += navItem({ key: "kayip", label: "Kayıp kayıtlar", count: missing, color: "#64748b", title: "Diskte artık bulunamayan kayıtlar" });
  $("#nav-main").innerHTML = h;

  // Raflar: kategoriler ve seçili kategorinin serileri
  const cats = [...new Set(live.map((f) => f.kategori))].sort(katSira);
  const [kind, val = ""] = S.shelf.split(":");
  const openCat = kind === "kat" ? val : kind === "seri" ? val.split("\u0001")[0] : null;
  $("#nav-shelves").innerHTML =
    cats
      .map((k) => {
        const inCat = live.filter((f) => f.kategori === k);
        let s = navItem({ key: `kat:${k}`, label: katAd(k), count: inCat.length });
        if (k === openCat && k !== PARCA_KAT) {
          const series = [...new Set(inCat.map((f) => f.seri).filter(Boolean))].sort(trCompare);
          for (const sr of series) s += navItem({ key: `seri:${k}\u0001${sr}`, label: sr, count: inCat.filter((f) => f.seri === sr).length, sub: true });
        }
        return s;
      })
      .join("") || `<li class="hint">Klasör ekleyince kategoriler burada görünür.</li>`;

  const counts = {};
  for (const f of figs) counts[f.status] = (counts[f.status] || 0) + 1;
  $("#nav-status").innerHTML = STATUSES.map((s) => navItem({ key: `durum:${s.key}`, label: s.label, count: counts[s.key] || 0, color: s.color })).join("");

  const tagCounts = new Map();
  for (const f of live) for (const t of f.tags) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
  $("#nav-tags").innerHTML = tagCounts.size
    ? [...tagCounts].sort((a, b) => trCompare(a[0], b[0])).map(([t, c]) => navItem({ key: `etiket:${t}`, label: "# " + t, count: c })).join("")
    : `<li class="hint">Figürlere etiket ekleyince burada görünür.</li>`;

  $("#nav-folders").innerHTML = S.folders.length
    ? S.folders
        .map((fo) =>
          navItem({
            key: `klasor:${fo.id}`,
            label: fo.path.split(/[\\/]/).filter(Boolean).pop() || fo.path,
            count: !fo.reachable ? "takılı değil" : fo.writable ? fo.count : `${fo.count} · salt okunur`,
            title: fo.path,
            extra: `${fo.reachable ? "" : `<button class="x show" data-relocate="${fo.id}" title="Klasörün yeni yerini göster">bul</button>`}<button class="x" data-remove-folder="${fo.id}" title="Klasörü arşivden çıkar">×</button>`,
          })
        )
        .join("")
    : `<li class="hint">Henüz klasör eklenmedi.</li>`;
}

$("#sidebar").addEventListener("click", async (e) => {
  const rm = e.target.closest("[data-remove-folder]");
  if (rm) {
    e.stopPropagation();
    const fo = S.folders.find((f) => f.id === Number(rm.dataset.removeFolder));
    const ok = await confirm(
      `"${fo.path}" klasörü arşivden çıkarılsın mı?\n\nDosyalar silinmez; ama bu klasördeki kayıtların durum, not, etiket ve kapakları arşivden kaldırılır.`,
      { title: "Klasörü çıkar", kind: "warning", okLabel: "Çıkar", cancelLabel: "Vazgeç" }
    );
    if (!ok) return;
    if (S.shelf === `klasor:${fo.id}`) S.shelf = "tum";
    await call("remove_folder", { id: fo.id });
    return reload();
  }
  const mv = e.target.closest("[data-relocate]");
  if (mv) {
    const path = await open({ directory: true, title: "Klasörün yeni yerini seç" });
    if (!path) return;
    await call("relocate_folder", { id: Number(mv.dataset.relocate), path });
    await reload();
    return rescan();
  }
  const li = e.target.closest("li[data-shelf]");
  if (!li) return;
  if (S.shelf !== li.dataset.shelf) emit("leave", S.shelf);
  S.shelf = li.dataset.shelf;
  saveView();
  renderSidebar();
  emit("view");
  $("#grid").scrollTop = 0;
});

on("data", renderSidebar);
on("counts", renderSidebar);
