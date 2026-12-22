// Satış kaydı penceresi ve detay panelindeki satış listesi.
import { confirm } from "@tauri-apps/plugin-dialog";
import { $, esc, fmtTl, toast } from "./util.js";
import { S, call, reload } from "./state.js";
import { estimateCost } from "./calc.js";

export const today = () => new Date().toLocaleDateString("sv-SE"); // yyyy-aa-gg
export const trDate = (iso) => iso.split("-").reverse().join(".");

export function salesHtml(f) {
  const list = S.sales.filter((s) => s.figure_id === f.id);
  const rows = list
    .map(
      (s) =>
        `<li data-act="sale-edit" data-sale="${s.id}" title="Düzenle"><span>${trDate(s.sold_at)}${s.customer ? " · " + esc(s.customer) : ""}${s.qty > 1 ? ` · ${s.qty} adet` : ""}</span><span>${fmtTl(s.price)} <small class="muted">kâr ${fmtTl(s.price - s.cost)}</small></span></li>`
    )
    .join("");
  return `${rows ? `<ul class="files">${rows}</ul>` : ""}<button class="btn small" data-act="sale-new">Satış ekle</button>`;
}

const dialog = $("#sale");
const form = $("#sale-form");
let current = null; // { figure } yeni kayıt, { sale } düzenleme
let unitCost = null;

const num = (v) => Number(String(v).replace(",", "."));

export function openSale({ figure = null, sale = null }) {
  current = { figure, sale };
  unitCost = figure ? estimateCost(figure) : null;
  $("#sale-title").textContent = sale ? "Satışı düzenle" : "Satış ekle";
  $("#sale-figure").textContent = sale?.figure_name || figure.name;
  form.qty.value = sale?.qty ?? 1;
  form.price.value = sale?.price ?? "";
  form.cost.value = sale?.cost ?? (unitCost == null ? "" : Math.round(unitCost));
  form.customer.value = sale?.customer ?? "";
  form.sold_at.value = sale?.sold_at ?? today();
  form.note.value = sale?.note ?? "";
  form.mark.checked = !sale;
  $("#sale-mark").hidden = !!sale;
  $("#sale-hint").textContent = sale ? "" : unitCost == null ? "Figür ölçülmediği için maliyet önerilemedi." : "Maliyet, baskı hesabındaki reçine tutarıdır; boya ve kargoyu sen ekle.";
  $("#sale-delete").hidden = !sale;
  $("#sale-customers").innerHTML = [...new Set(S.sales.map((s) => s.customer).filter(Boolean))].map((c) => `<option value="${esc(c)}">`).join("");
  profit();
  dialog.showModal();
  form.price.focus();
}

function profit() {
  const p = num(form.price.value || 0) - num(form.cost.value || 0);
  $("#sale-profit").textContent = Number.isFinite(p) ? fmtTl(p) : "—";
}

form.addEventListener("input", (e) => {
  // Maliyet elle değiştirilmediyse adetle birlikte artar.
  if (e.target === form.cost) unitCost = null;
  if (e.target === form.qty && unitCost != null) form.cost.value = Math.round(unitCost * Math.max(1, +form.qty.value || 1));
  profit();
});

form.addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "kaydet") return;
  e.preventDefault();
  const { figure, sale } = current;
  await call("save_sale", {
    sale: {
      id: sale?.id ?? 0,
      figure_id: sale ? sale.figure_id : figure.id,
      qty: Math.trunc(+form.qty.value),
      price: num(form.price.value || 0),
      cost: num(form.cost.value || 0),
      customer: form.customer.value,
      sold_at: form.sold_at.value,
      note: form.note.value,
    },
  });
  if (!sale && form.mark.checked) await call("set_status", { ids: [figure.id], status: "satildi" });
  dialog.close();
  await reload();
  toast("Satış kaydedildi");
});

$("#sale-delete").addEventListener("click", async () => {
  if (!(await confirm("Bu satış kaydı silinsin mi?", { title: "Satışı sil", kind: "warning", okLabel: "Sil", cancelLabel: "Vazgeç" }))) return;
  await call("delete_sale", { id: current.sale.id });
  dialog.close();
  await reload();
});
