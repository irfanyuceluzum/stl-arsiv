// İstatistik hesapları (DOM'suz, testli).
export const MONTHS = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

const sum = (list) => list.reduce((t, s) => ({ qty: t.qty + s.qty, price: t.price + s.price, cost: t.cost + s.cost }), { qty: 0, price: 0, cost: 0 });
const withProfit = (t) => ({ ...t, profit: t.price - t.cost });

export const years = (sales, now) => [...new Set([String(now), ...sales.map((s) => s.sold_at.slice(0, 4))])].sort().reverse();

/** Yılın toplamı, 12 ayı ve en çok gelir getiren figürleri. */
export function yearStats(sales, year) {
  const list = sales.filter((s) => s.sold_at.startsWith(year + "-"));
  const months = MONTHS.map((name, i) => ({ name, ...withProfit(sum(list.filter((s) => +s.sold_at.slice(5, 7) === i + 1))) }));
  const by = new Map();
  for (const s of list) {
    const k = s.figure_id ?? "ad:" + s.figure_name;
    by.set(k, { name: s.figure_name, list: [...(by.get(k)?.list || []), s] });
  }
  const top = [...by.values()].map((x) => ({ name: x.name, ...withProfit(sum(x.list)) })).sort((a, b) => b.price - a.price).slice(0, 5);
  return { list, total: withProfit(sum(list)), months, top };
}

/** Grafik ekseni için yuvarlak üst sınır. */
export function niceMax(v) {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= v);
}

/** Raflara göre kayıt sayısı ve boyut, büyükten küçüğe. */
export function shelves(figs) {
  const by = new Map();
  for (const f of figs) {
    if (f.missing) continue;
    const t = by.get(f.kategori) || { name: f.kategori, count: 0, size: 0 };
    t.count++;
    t.size += f.size;
    by.set(f.kategori, t);
  }
  return [...by.values()].sort((a, b) => b.size - a.size);
}
