// Gelen kutusu: İndirilenler'deki yeni modelleri doğru rafa yerleştirme.
import { invoke } from "@tauri-apps/api/core";
import { $, esc, fmtSize, fmtDate, trCompare, toast } from "./util.js";
import { PARCA_KAT, katAd, katSira, gelenOner } from "./rules.js";
import { S, call, emit, on } from "./state.js";
import { registerPage } from "./grid.js";
import { rescan } from "./scan.js";

const IB = { data: null, error: null, placed: 0, loading: false };

export async function refreshInboxCount() {
  try {
    IB.data = await invoke("inbox_list");
    IB.error = null;
  } catch (e) {
    IB.error = String(e);
  }
  const n = IB.data?.items.length || 0;
  if (n !== S.inboxCount) {
    S.inboxCount = n;
    emit("counts");
  }
  if (S.shelf === "gelen") draw();
}

function openInbox() {
  draw();
  if (!IB.loading) {
    IB.loading = true;
    refreshInboxCount().finally(() => (IB.loading = false));
  }
}

function shelfOptions() {
  const live = S.figs.filter((f) => !f.missing);
  const cats = [...new Set(live.map((f) => f.kategori))];
  for (const k of ["DC", "Marvel", "Anime", "Oyunlar", "Film ve Dizi", "Diğer Figürler"]) if (!cats.includes(k)) cats.push(k);
  cats.sort(katSira);
  const out = [];
  for (const k of cats) {
    out.push({ value: k, label: katAd(k) });
    if (k === PARCA_KAT) continue;
    for (const s of [...new Set(live.filter((f) => f.kategori === k && f.seri).map((f) => f.seri))].sort(trCompare))
      out.push({ value: `${k}/${s}`, label: `${katAd(k)} / ${s}` });
  }
  return out;
}

const key = (d) => `${d.name}|${d.size}`;

let drawn = "";

/** Yalnızca içerik değiştiyse çizer: düzenli yenileme, yazılan klasör adını silmesin. */
function draw() {
  const grid = $("#grid");
  const now = JSON.stringify([IB.data, IB.error, IB.placed, S.folders, S.figs.length]);
  if (now === drawn && grid.querySelector(".inbox")) return;
  drawn = now;
  $("#count").textContent = IB.data ? `${IB.data.items.length} öğe bekliyor` : "";
  if (!IB.data && !IB.error) {
    grid.innerHTML = `<div class="inbox"><p class="muted">İndirilenler klasörüne bakılıyor…</p></div>`;
    return;
  }
  let h = `<div class="inbox">`;
  if (IB.placed)
    h += `<div class="banner"><p>${IB.placed} öğe yerleştirildi. Raflarda görünmesi için arşivi güncelle.</p><button class="btn primary" data-ib="rescan">Arşivi güncelle</button></div>`;
  h += `<div class="ib-top"><span>İzlenen klasör: <code>${esc(IB.data?.dir || "İndirilenler")}</code></span>
        <a href="#" data-ib="refresh">Yeniden bak</a>${IB.data?.ignored ? `<a href="#" data-ib="restore">Yoksayılan ${IB.data.ignored} öğeyi geri getir</a>` : ""}</div>`;
  if (IB.error) h += `<div class="none"><h3>İndirilenler klasörü okunamadı</h3><p>${esc(IB.error)}</p></div>`;
  else if (!S.folders.length) h += `<div class="none"><p>Önce bir arşiv klasörü ekle.</p></div>`;
  if (S.folders.some((r) => r.reachable && !r.writable))
    h += `<p class="note">Arşiv diski salt okunur bağlı (macOS NTFS diskleri yalnızca okuyabilir), bu yüzden dosyalar Mac'ten o diske taşınamaz. Windows'ta ya da exFAT biçimli bir diskte yerleştirme çalışır.</p>`;
  else if (!IB.data.items.length)
    h += `<div class="none"><h3>Gelen kutusu boş</h3><p>İndirilenler klasörüne yeni bir STL, 3MF ya da model arşivi indirdiğinde burada görünür; tek tuşla doğru rafa yerleştirebilirsin.</p></div>`;
  else {
    const opts = shelfOptions();
    const roots = S.folders.filter((f) => f.reachable);
    if (!roots.length) h += `<p class="note">Arşiv diski takılı değil. Yerleştirmek için diski tak; liste kendiliğinden güncellenir.</p>`;
    h += IB.data.items
      .map((d, i) => {
        const o = gelenOner(d, S.figs);
        // Önerilen raf henüz yoksa da seçilebilsin; yoksa seçim sessizce ilk rafa kayar.
        const shelves = opts.some((x) => x.value === o.raf) ? opts : [...opts, { value: o.raf, label: katAd(o.raf) }];
        const type = d.folder ? "Klasör" : (d.name.split(".").pop() || "").toUpperCase().slice(0, 7);
        const inner = d.inner_3d > 0 && (d.folder || d.archive) ? `, içinde ${d.inner_3d} model dosyası` : "";
        const root = o.folderId && roots.some((r) => r.id === o.folderId) ? o.folderId : roots[0]?.id;
        const names = [...new Set(S.figs.filter((f) => !f.tek && (f.seri ? `${f.kategori}/${f.seri}` : f.kategori) === o.raf).map((f) => f.rel.split("/").pop()))];
        return `<div class="ib-row" data-i="${i}">
          <div class="ib-type">${esc(type)}</div>
          <div class="ib-info"><b>${esc(d.name)}</b><span class="muted">${fmtSize(d.size)}, ${fmtDate(d.mtime)}${esc(inner)}</span><span class="muted">Öneri: ${esc(o.neden)}</span></div>
          <div class="ib-target">
            ${roots.length > 1 ? `<label>Arşiv<select data-k="root">${roots.map((r) => `<option value="${r.id}" ${r.id === root ? "selected" : ""}>${esc(r.path)}</option>`).join("")}</select></label>` : `<input type="hidden" data-k="root" value="${root ?? ""}">`}
            <label>Raf<select data-k="shelf">${shelves.map((x) => `<option value="${esc(x.value)}" ${x.value === o.raf ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>
            <label>Klasör adı<input type="text" data-k="name" value="${esc(o.ad)}" list="ib-names-${i}" placeholder="${d.folder ? "Figür adı" : "Boşsa rafa doğrudan konur"}"><datalist id="ib-names-${i}">${names.map((n) => `<option value="${esc(n)}">`).join("")}</datalist></label>
            ${d.archive ? `<label class="check"><input type="checkbox" data-k="extract" ${d.inner_3d !== 0 ? "checked" : ""}> Arşivi aç</label>` : ""}
          </div>
          <div class="ib-actions"><button class="btn primary" data-ib="place" ${S.folders.find((r) => r.id === root)?.writable ? "" : `disabled title="${roots.length ? "Arşiv diski salt okunur" : "Arşiv diski takılı değil"}"`}>Yerleştir</button><button class="btn" data-ib="ignore">Yoksay</button></div>
        </div>`;
      })
      .join("");
  }
  grid.innerHTML = h + `</div>`;
}

$("#grid").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-ib]");
  if (!b || S.shelf !== "gelen") return;
  e.preventDefault();
  const act = b.dataset.ib;
  if (act === "refresh") return refreshInboxCount();
  if (act === "restore") {
    await call("inbox_ignore", { key: null });
    return refreshInboxCount();
  }
  if (act === "rescan") {
    IB.placed = 0;
    draw();
    return rescan();
  }
  const row = b.closest(".ib-row");
  const d = IB.data.items[Number(row.dataset.i)];
  if (act === "ignore") {
    await call("inbox_ignore", { key: key(d) });
    return refreshInboxCount();
  }
  if (act === "place") {
    const v = (k) => row.querySelector(`[data-k="${k}"]`);
    const shelf = v("shelf").value;
    const name = v("name").value.trim();
    if (!name && d.folder) return toast("Klasör adı gir", "error");
    const folderId = Number(v("root").value);
    if (!folderId) return toast("Önce bir arşiv klasörü ekle", "error");
    b.disabled = true;
    b.textContent = "Taşınıyor…";
    try {
      const r = await invoke("inbox_place", { name: d.name, folderId, target: name ? `${shelf}/${name}` : shelf, extract: !!v("extract")?.checked });
      IB.placed++;
      toast(r.message ? `Taşındı, ama: ${r.message}` : r.extracted ? "Taşındı ve arşiv açıldı" : "Taşındı", r.message ? "error" : "");
    } catch (err) {
      toast(`Yerleştirilemedi: ${err}`, "error");
    }
    refreshInboxCount();
  }
});

// Gelen kutusundan çıkınca yerleştirilenler varsa arşivi güncelle.
on("leave", (shelf) => {
  if (shelf !== "gelen" || !IB.placed) return;
  IB.placed = 0;
  setTimeout(() => rescan(), 0);
});

registerPage("gelen", openInbox);
