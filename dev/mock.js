// Tauri komutlarının uydurma verili karşılıkları (yalnızca geliştirme).
const offline = location.search.includes("offline");
const svg = (t, h) =>
  "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="400"><rect width="320" height="400" fill="hsl(${h} 35% 32%)"/><text x="160" y="215" font-size="52" fill="#fff" text-anchor="middle" font-family="sans-serif">${t}</text></svg>`);
const cats = { DC: ["Batman", "Joker", "Harley Quinn"], Marvel: ["Venom", "Thor", "Iron Man"], Anime: ["Zoro", "Ryuk", "Zenitsu"], Oyunlar: ["Kratos", "Geralt", "Nemesis"] };
const st = ["yeni", "yeni", "basilacak", "basiliyor", "basildi", "boyandi", "satista", "satildi"];
const figs = [];
for (const [k, names] of Object.entries(cats))
  for (let i = 0; i < 12; i++) {
    const id = figs.length + 1;
    const name = names[i % 3] + (i > 2 ? ` ${i}` : "");
    const img = i % 4 === 3 ? [] : [svg(name.slice(0, 2), id * 29)];
    figs.push({ id, folder_id: 1, uid: "u" + id, rel: `${k}/${name}`, name, kategori: k, seri: i % 3 === 0 ? names[0] + " Serisi" : "", is_tag: "", tek: false, parca: false, size: (id * 37 + 90) * 1e6, mtime: 1.79e9 + id * 9e4, types: i % 2 ? { stl: 4 + i, lys: 1 } : { stl: 4 + i }, destekli: !!(i % 2), desteksiz: true, images: offline ? img.map(() => "/yok.jpg") : img, thumb: img[0] ?? null, cover: "", has_preview: false, file_count: 6 + i, stl_count: 4 + i, stl_size: 9e8, status: st[id % 8], status_at: null, notes: "", fav: id === 2, ml: i % 2 ? 180 + i * 20 : null, h: i % 2 ? 210 : null, part_sel: null, missing: false, added_at: "", tags: [] });
  }
let sales = [
  [1, 1, 1500, 420, "Ali", "2026-12-12"], [2, 1, 2400, 700, "Ayşe", "2026-11-03"], [5, 2, 3100, 900, "", "2026-11-21"], [9, 1, 950, 300, "Can", "2026-08-15"], [1, 1, 1400, 400, "Ece", "2026-06-02"], [3, 1, 800, 250, "", "2025-10-10"],
].map(([f, qty, price, cost, customer, sold_at], i) => ({ id: i + 1, figure_id: f, figure_name: figs[f - 1].name, qty, price, cost, customer, sold_at, note: "" }));
const files = (id) => [["kafa.stl", 25e6], ["govde.stl", 90e6], ["destekli/kafa.lys", 30e6], [`foto-${id}.jpg`, 4e5]];
const dup = () => [{ size: 90e6, files: [1, 14].map((i) => ({ figure_id: i, figure: figs[i - 1].name, inner: "govde.stl", path: `/Volumes/Elements/${figs[i - 1].rel}/govde.stl`, tek: false })) }];
const fig = (id) => figs.find((f) => f.id === id);
const settings = { print: { fiyat: 800, yogunluk: 1.1, destek: 15 } };
const COMMANDS = {
  list_folders: () => [{ id: 1, path: "/Volumes/Elements", count: figs.length, reachable: !offline, writable: location.search.includes("yazilir") }],
  list_figures: () => structuredClone(figs),
  list_sales: () => structuredClone(sales),
  scan_all: () => ({ added: 0, moved: 0, missing: 0, total: figs.length, imported: 0, unreachable: offline ? ["/Volumes/Elements"] : [] }),
  get_figure: ({ id }) => ({ path: "/Volumes/Elements/" + fig(id).rel, files: files(id), folder_images: fig(id).images }),
  status_log: () => [],
  set_status: ({ ids, status }) => ids.forEach((i) => (fig(i).status = status)),
  set_notes: ({ id, notes }) => (fig(id).notes = notes),
  set_fav: ({ ids, fav }) => ids.forEach((i) => (fig(i).fav = fav)),
  add_tag: ({ ids, name }) => ids.forEach((i) => fig(i).tags.push(name)),
  remove_tag: ({ id, name }) => (fig(id).tags = fig(id).tags.filter((t) => t !== name)),
  search_files: () => [],
  get_setting: ({ key }) => settings[key] ?? null,
  set_setting: ({ key, value }) => (settings[key] = value),
  measure: ({ inners }) => inners.map((inner, k) => ({ inner, size: 1, volume: 9e4 + k * 4e4, area: 2e4, min: [0, 0, 0], max: [60, 50, 110 + k * 60], triangles: 9 })),
  set_olcu: ({ id, ml, h }) => Object.assign(fig(id), { ml, h }),
  set_part_sel: ({ id, sel }) => (fig(id).part_sel = sel),
  save_sale: ({ sale }) => {
    const old = sales.find((s) => s.id === sale.id);
    if (old) return Object.assign(old, sale, { figure_name: old.figure_name }).id;
    sales.unshift({ ...sale, id: Date.now(), figure_name: fig(sale.figure_id).name });
  },
  delete_sale: ({ id }) => (sales = sales.filter((s) => s.id !== id)),
  find_duplicates: dup,
  inbox_list: () => ({ dir: "/Users/ben/Downloads", ignored: 0, items: [{ name: "Batman Bust.zip", size: 25e7, mtime: 1.79e9, folder: false, archive: true, inner_3d: 6 }] }),
  "plugin:dialog|confirm": () => true,
  "plugin:dialog|message": () => "Ok",
};
window.__TAURI_INTERNALS__ = {
  transformCallback: () => Math.random(),
  convertFileSrc: (p) => p,
  invoke: async (cmd, args = {}) => COMMANDS[cmd]?.(args) ?? null,
};
