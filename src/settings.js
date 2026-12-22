// Ayarlar penceresi: yazıcı, reçine ve yedekleme.
import { confirm, message, open, save } from "@tauri-apps/plugin-dialog";
import { $, esc, fmtNum, fmtSize, toast } from "./util.js";
import { YAZICILAR } from "./rules.js";
import { S, call, loadSettings, reload, savePrint } from "./state.js";
import { rescan } from "./scan.js";
import { today } from "./sales.js";

export function openSettings(after) {
  const d = $("#settings");
  const f = $("#settings-form");
  const a = S.print;
  const sel = f.yazici;
  sel.innerHTML =
    YAZICILAR.map((y) => `<option${y.ad === a.yazici ? " selected" : ""}>${esc(y.ad)}</option>`).join("") +
    `<option${YAZICILAR.some((y) => y.ad === a.yazici) ? "" : " selected"}>Diğer (ölçüleri kendim gireceğim)</option>`;
  for (const k of ["fiyat", "yogunluk", "doluluk", "duvar", "destek", "x", "y", "z"]) f[k].value = a[k];
  sel.onchange = () => {
    const y = YAZICILAR.find((v) => v.ad === sel.value);
    if (y) [f.x.value, f.y.value, f.z.value] = [y.x, y.y, y.z];
  };
  d.onclose = async () => {
    if (d.returnValue !== "kaydet") return;
    await savePrint({
      fiyat: +f.fiyat.value,
      yogunluk: +f.yogunluk.value,
      doluluk: Math.max(0, Math.min(100, +f.doluluk.value)),
      duvar: +f.duvar.value,
      destek: +f.destek.value,
      x: +f.x.value,
      y: +f.y.value,
      z: +f.z.value,
      yazici: sel.value,
    });
    toast("Ayarlar kaydedildi");
    after?.();
  };
  d.returnValue = "";
  d.showModal();
}

// ---------------- Yedekleme ----------------

const FILTER = [{ name: "STL Arşivi yedeği", extensions: ["zip"] }];

$("#backup-save").addEventListener("click", async () => {
  const path = await save({ title: "Yedeği kaydet", defaultPath: `stl-arsivi-yedek-${today()}.zip`, filters: FILTER });
  if (!path) return;
  toast("Yedek alınıyor…");
  toast(`Yedek kaydedildi (${fmtSize(await call("backup_to", { path }))})`);
});

$("#backup-restore").addEventListener("click", async () => {
  if (S.scanning) return toast("Önce taramanın bitmesini bekle", "error");
  const path = await open({ title: "Yedek seç", filters: FILTER });
  if (!path) return;
  const ok = await confirm(
    "Durum, not, etiket, kapak, satış ve ayarların yerine yedektekiler gelecek. STL dosyalarına dokunulmaz.\n\nŞu anki veritabanının bir kopyası uygulamanın “yedekler” klasöründe saklanır.",
    { title: "Yedeği geri yükle", kind: "warning", okLabel: "Geri yükle", cancelLabel: "Vazgeç" }
  );
  if (!ok) return;
  const r = await call("restore_from", { path });
  $("#settings").close();
  await loadSettings();
  await reload();
  await message(`${fmtNum(r.figures)} kayıt geri yüklendi.`, { title: "Yedek geri yüklendi" });
  rescan({ quiet: true });
});
