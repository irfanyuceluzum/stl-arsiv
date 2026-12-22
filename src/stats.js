// Satış ve istatistik sayfası.
import { $, STATUS, esc, fmtNum, fmtSize, fmtTl } from "./util.js";
import { katAd } from "./rules.js";
import { S } from "./state.js";
import { registerPage } from "./grid.js";
import { saveCsv } from "./csv.js";
import { openSale, trDate } from "./sales.js";
import { niceMax, shelves, yearStats, years } from "./stats-data.js";

let year = String(new Date().getFullYear());

const tile = (label, value, sub = "") => `<div class="tile-stat"><span>${label}</span><b>${value}</b><small>${sub}</small></div>`;

function chart({ months }) {
  const max = niceMax(Math.max(...months.map((m) => m.price)));
  const best = Math.max(...months.map((m) => m.price));
  const bars = months
    .map((m) => {
      const tip = `${m.name} ${year}: gelir ${fmtTl(m.price)}, maliyet ${fmtTl(m.cost)}, kâr ${fmtTl(m.profit)}, ${m.qty} adet`;
      return `<div class="col" tabindex="0" aria-label="${tip}">
        <div class="plot">${m.price && m.price === best ? `<em style="bottom:${(m.price / max) * 100}%">${fmtTl(m.price)}</em>` : ""}<i style="height:${(m.price / max) * 100}%"></i></div>
        <span>${m.name}</span>
        <div class="tip"><b>${m.name} ${year}</b><dl><dt>Gelir</dt><dd>${fmtTl(m.price)}</dd><dt>Maliyet</dt><dd>${fmtTl(m.cost)}</dd><dt>Kâr</dt><dd>${fmtTl(m.profit)}</dd><dt>Adet</dt><dd>${m.qty}</dd></dl></div>
      </div>`;
    })
    .join("");
  return `<div class="chart"><div class="axis"><span>${fmtTl(max)}</span><span>${fmtTl(max / 2)}</span><span>0</span></div><div class="cols">${bars}</div></div>`;
}

function draw() {
  $("#count").textContent = "";
  const all = years(S.sales, new Date().getFullYear());
  if (!all.includes(year)) year = all[0];
  const st = yearStats(S.sales, year);
  const live = S.figs.filter((f) => !f.missing);
  const real = live.filter((f) => !f.parca);
  const n = (k) => real.filter((f) => f.status === k).length;
  const done = ["basildi", "boyandi", "satista", "satildi"].reduce((t, k) => t + n(k), 0);
  const cats = shelves(live);
  const biggest = cats[0]?.size || 1;

  $("#grid").innerHTML = `<div class="stats">
    <div class="st-head"><h2>Satışlar</h2><select id="st-year" aria-label="Yıl">${all.map((y) => `<option ${y === year ? "selected" : ""}>${y}</option>`).join("")}</select>
      <span class="spacer"></span><button class="btn small" id="st-csv" ${st.list.length ? "" : "disabled"}>Satışları indir</button></div>
    ${
      st.list.length
        ? `<div class="tiles-row">
        ${tile("Gelir", fmtTl(st.total.price))}
        ${tile("Maliyet", fmtTl(st.total.cost))}
        ${tile("Kâr", fmtTl(st.total.profit), st.total.price ? `kâr oranı %${fmtNum((st.total.profit / st.total.price) * 100)}` : "")}
        ${tile("Satılan", `${fmtNum(st.total.qty)} adet`, `ortalama ${fmtTl(Math.round(st.total.price / st.total.qty))}`)}
      </div>
      <section><h3>Aylık gelir</h3>${chart(st)}</section>
      <section><h3>En çok gelir getirenler</h3><table class="list"><thead><tr><th>Figür</th><th class="r">Adet</th><th class="r">Gelir</th><th class="r">Kâr</th></tr></thead><tbody>
        ${st.top.map((t) => `<tr><td>${esc(t.name)}</td><td class="r">${t.qty}</td><td class="r">${fmtTl(t.price)}</td><td class="r">${fmtTl(t.profit)}</td></tr>`).join("")}</tbody></table></section>
      <section><h3>Satış kayıtları</h3><table class="list click"><thead><tr><th>Tarih</th><th>Figür</th><th>Müşteri</th><th class="r">Adet</th><th class="r">Tutar</th><th class="r">Kâr</th><th>Not</th></tr></thead><tbody>
        ${st.list.map((s) => `<tr data-sale="${s.id}" tabindex="0" title="Düzenle"><td>${trDate(s.sold_at)}</td><td>${esc(s.figure_name)}</td><td>${esc(s.customer)}</td><td class="r">${s.qty}</td><td class="r">${fmtTl(s.price)}</td><td class="r">${fmtTl(s.price - s.cost)}</td><td class="muted">${esc(s.note)}</td></tr>`).join("")}</tbody></table></section>`
        : `<p class="note">${year} için satış kaydı yok. Bir figürü açıp “Satış ekle” dediğinde gelir, maliyet ve kâr burada toplanır.</p>`
    }
    <div class="st-head"><h2>Arşiv</h2></div>
    <div class="tiles-row">
      ${tile("Kayıt", fmtNum(real.length), fmtSize(real.reduce((t, f) => t + f.size, 0)))}
      ${tile("Basılan", fmtNum(done), real.length ? `tamamlanma %${fmtNum((done / real.length) * 100, 1)}` : "")}
      ${tile(STATUS.basilacak.label, fmtNum(n("basilacak")), `şu an basılan: ${n("basiliyor")}`)}
      ${tile(STATUS.satista.label, fmtNum(n("satista")))}
    </div>
    <section><h3>Raflara göre boyut</h3><div class="hbars">${cats
      .map((c) => `<span class="n">${esc(katAd(c.name))}</span><div><i style="width:${Math.max(0.5, (c.size / biggest) * 100)}%"></i></div><span class="v">${fmtSize(c.size)} <small class="muted">${c.count} kayıt</small></span>`)
      .join("")}</div></section>
  </div>`;
}

const saleOf = (e) => S.sales.find((s) => s.id === Number(e.target.closest("tr[data-sale]")?.dataset.sale));

$("#grid").addEventListener("click", (e) => {
  if (e.target.id === "st-csv") {
    const rows = [["Tarih", "Figür", "Müşteri", "Adet", "Tutar (₺)", "Maliyet (₺)", "Kâr (₺)", "Not"]];
    for (const s of yearStats(S.sales, year).list) rows.push([trDate(s.sold_at), s.figure_name, s.customer, s.qty, fmtNum(s.price, 2), fmtNum(s.cost, 2), fmtNum(s.price - s.cost, 2), s.note]);
    return saveCsv(`satislar-${year}.csv`, rows);
  }
  const sale = S.shelf === "istatistik" && saleOf(e);
  if (sale) openSale({ sale });
});
$("#grid").addEventListener("keydown", (e) => {
  const sale = e.key === "Enter" && S.shelf === "istatistik" && saleOf(e);
  if (sale) openSale({ sale });
});
$("#grid").addEventListener("change", (e) => {
  if (e.target.id !== "st-year") return;
  year = e.target.value;
  draw();
});

registerPage("istatistik", draw);
