// Eski "Figür Arşivi"nden aktarılan kurallar: parça seçimi, baskı hesabı, gelen kutusu
// önerisi, görsel arama metni. Davranış eskisiyle aynı kalsın diye olabildiğince birebir.
import { trLower } from "./util.js";

export const PARCA_KAT = "Ev-Dekor ve Karışık";
export const KATEGORI_SIRASI = ["DC", "Marvel", "Anime", "Oyunlar", "Film ve Dizi", "Diğer Figürler", "stl basılacak", "Siteye Hazırlanacak Baskılar", PARCA_KAT];
const KAT_AD = { "stl basılacak": "Basılacak klasörü", "Siteye Hazırlanacak Baskılar": "Siteye hazırlanacaklar" };
export const katAd = (k) => KAT_AD[k] || k;
export const katSira = (a, b) => {
  const ia = KATEGORI_SIRASI.indexOf(a),
    ib = KATEGORI_SIRASI.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, "tr");
};

// ---------- Hangi STL'ler (önizleme ve baskı hesabı için) ----------

export const DESTEK_RX = /pre[\s_\-]?supp|presupp|(^|[\/_\s])supported|destekli|psup|_sup\b|_sup\./i;
export const DESTEKSIZ_RX = /(non|un|no)[\s_\-]?supp|desteksiz|unsupported/i;
const BIRLESIK_RX = /merged|uncut|full|birlesik/i;
const VARYANT_RX = /bust|büst|support|destek|scale|ölçek|\d+\s*mm|(^|[\s_-])v\d|version|pose|lys|lychee|chitubox|merged|uncut|split|cut|full|mini|\d+\s*%|^\d+$/i;
export const BUTCE = 1600 * 1048576; // bir figür için okunacak en fazla STL

/** Figürün STL dosyaları: [{ yol, boyut }] (tek dosyalık kayıtta yol "" olur). */
export function stlListesi(f, files) {
  if (f.tek) return /\.stl$/i.test(f.rel) ? [{ yol: "", ad: f.rel.split("/").pop(), boyut: f.size }] : [];
  return (files || [])
    .filter(([p]) => /\.stl$/i.test(p) && !p.split("/").pop().startsWith("._"))
    .map(([p, b]) => ({ yol: p, ad: p, boyut: b }));
}

/** Destekli kopyalar ve aynı parçanın alternatifleri çift sayılmasın diye desteksiz ana seti seçer. */
export function stlSec(liste, butce = BUTCE) {
  if (!liste.length) return [];
  const desteksiz = liste.filter((x) => DESTEKSIZ_RX.test(x.yol) || !DESTEK_RX.test(x.yol));
  let s = desteksiz.length ? desteksiz : liste;
  const kokteki = s.filter((x) => !x.yol.includes("/"));
  const grup = new Map();
  for (const x of s)
    if (x.yol.includes("/")) {
      const k = x.yol.split("/")[0];
      grup.set(k, (grup.get(k) || []).concat([x]));
    }
  const top = (a) => a.reduce((t, x) => t + x.boyut, 0);
  if (kokteki.length) s = kokteki.concat(...[...grup.entries()].filter(([k]) => !VARYANT_RX.test(k)).map(([, v]) => v));
  else if (grup.size > 1) s = [...grup.values()].sort((a, b) => top(b) - top(a))[0];
  const birlesik = s.filter((x) => BIRLESIK_RX.test(x.yol));
  if (birlesik.length && birlesik.length < s.length && top(birlesik) <= butce) s = birlesik;
  else if (birlesik.length && birlesik.length < s.length) s = s.filter((x) => !BIRLESIK_RX.test(x.yol));
  s = s.slice().sort((a, b) => b.boyut - a.boyut);
  const secilen = [];
  let t = 0;
  for (const x of s) {
    if (t + x.boyut > butce && secilen.length) continue;
    secilen.push(x);
    t += x.boyut;
  }
  return secilen;
}

// ---------- Baskı hesabı ----------

export const YAZICILAR = [
  { ad: "Elegoo Saturn 4 Ultra", x: 218.88, y: 122.88, z: 220 },
  { ad: "Elegoo Saturn 3 / 3 Ultra", x: 218.88, y: 122.88, z: 250 },
  { ad: "Elegoo Mars 5 Ultra", x: 153.36, y: 77.76, z: 165 },
  { ad: "Elegoo Mars 4", x: 153.36, y: 77.76, z: 175 },
  { ad: "Anycubic Photon Mono M7 Pro", x: 223.78, y: 126.38, z: 230 },
  { ad: "Anycubic Photon Mono M5s", x: 218.88, y: 122.88, z: 200 },
  { ad: "Anycubic Photon Mono 4", x: 153.4, y: 87, z: 165 },
  { ad: "Creality Halot-Mage 8K", x: 228, y: 128, z: 230 },
  { ad: "Phrozen Sonic Mighty 8K", x: 218, y: 123, z: 235 },
];

export function ayarlar(a = {}) {
  const n = (v, d) => (v != null && !isNaN(+v) ? +v : d);
  return {
    fiyat: n(a.fiyat, 1200),
    yogunluk: n(a.yogunluk, 1.1),
    destek: n(a.destek, 15),
    x: n(a.x, 218.88),
    y: n(a.y, 122.88),
    z: n(a.z, 220),
    yazici: a.yazici || "Elegoo Saturn 4 Ultra",
    doluluk: n(a.doluluk, 100),
    duvar: n(a.duvar, 2),
    ayarlandi: a.fiyat != null,
  };
}

/** Seçili parçaların toplam boyu (önizlemeyle aynı dik eksen kuralı), eni, derinliği ve dolu hacmi. */
export function olcuDurumu(parcalar) {
  if (!parcalar.length) return null;
  const mn = [Infinity, Infinity, Infinity],
    mx = [-Infinity, -Infinity, -Infinity];
  let v = 0;
  for (const p of parcalar) {
    v += p.volume;
    for (let i = 0; i < 3; i++) {
      mn[i] = Math.min(mn[i], p.min[i]);
      mx[i] = Math.max(mx[i], p.max[i]);
    }
  }
  const b = [mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]];
  const yYukari = b[1] > b[2] * 1.6 && b[1] > b[0];
  return { ml: v / 1000, boy: yYukari ? b[1] : b[2], en: b[0], derin: yYukari ? b[2] : b[1] };
}

/** Bir parçanın basılan malzeme hacmi (mm³): duvar kabuğu + iç kısmın doluluk oranı kadarı. */
export function malzeme(p, o, a) {
  const v = p.volume * o * o * o;
  if (a.doluluk >= 100 || p.area == null) return v;
  const kabuk = Math.min(v, p.area * o * o * a.duvar);
  return kabuk + ((v - kabuk) * a.doluluk) / 100;
}

export function sigarMi(p, o, a) {
  const d = [0, 1, 2].map((i) => (p.max[i] - p.min[i]) * o).sort((x, y) => y - x);
  const t = [a.x, a.y, a.z].sort((x, y) => y - x);
  return d[0] <= t[0] && d[1] <= t[1] && d[2] <= t[2];
}

// ---------- Kapak araması ----------

export function aramaMetni(f) {
  let s = f.name
    .replace(/\((destekli|desteksiz|kişiye özel|çok parçalı|atlı|dans eden)\)/gi, " ")
    .replace(/\bHeykel\b/gi, "sculpture")
    .replace(/ - /g, " ")
    .replace(/[_]+/g, " ");
  if (f.seri && !trLower(s).includes(trLower(f.seri))) s = f.seri + " " + s;
  s = s.replace(/\s+/g, " ").trim();
  return f.parca ? s + " 3d print" : s + " 3d print figure";
}

/** Kapak görseli olmayan kart için baş harfler. */
export function basHarf(ad) {
  const s = ad.replace(/\([^)]*\)/g, " ").split(/ - /)[0].replace(/[_\-.]+/g, " ").trim();
  const k = s.split(/\s+/).filter((w) => /\p{L}|\d/u.test(w));
  return ((k[0]?.[0] || "?") + (k[1]?.[0] || "")).toLocaleUpperCase("tr");
}

// ---------- Gelen kutusu önerisi ----------

const ANAHTAR_KELIME = {
  DC: "batman joker harley quinn superman wonder woman bane robin penguin poison ivy catwoman flash aquaman darkseid luthor riddler two-face scarecrow nightwing deathstroke green lantern supergirl red hood",
  Marvel:
    "spider spiderman spider-man venom deadpool wolverine iron man ironman thor hulk loki thanos captain america black widow doom daredevil punisher scarlet witch groot rocket carnage moon knight magneto storm x-men avengers black panther ghost rider blade gambit cyclops vision ultron miles morales",
  Anime:
    "naruto kakashi sasuke itachi madara goku vegeta gohan dragon ball luffy zoro sanji one piece demon slayer tanjiro zenitsu nezuko inosuke rengoku jujutsu gojo sukuna itadori megumi deku bakugo all might my hero bleach ichigo aizen titan levi eren mikasa death note ryuk light yagami pokemon pikachu charmander chainsaw denji berserk guts hellsing alucard evangelion sailor moon hunter gon killua frieren solo leveling jinwoo spy family anya",
  Oyunlar:
    "kratos atreus god of war mortal kombat scorpion sub-zero subzero ermac raiden resident evil nemesis jill leon silent hill pyramid head witcher geralt ciri yennefer zelda link ganon mario luigi bowser sonic street fighter ryu ken chun-li sagat tekken halo master chief elden ring malenia dark souls diablo warcraft arthas overwatch fortnite lara croft tomb raider assassin ezio altair tsushima jin sakai yotei atsu arc raiders last of us joel ellie doom slayer bloodborne dungeons dragons strahd warhammer prince of persia cyberpunk metal gear snake final fantasy cloud sephiroth kingdom hearts hollow knight genshin league of legends dota silkroad",
  "Film ve Dizi":
    "star wars yoda mandalorian grogu boba fett darth vader stormtrooper jedi sith lord of the rings nazgul gandalf frodo gollum sauron hobbit harry potter dumbledore voldemort game of thrones dragon targaryen mask vendetta crow predator alien xenomorph terminator freddy jason voorhees chucky pennywise supernatural stranger things vecna tmnt ninja turtles kpop demon hunters blue eye samurai mizu matrix john wick pirates jack sparrow ghostbusters jurassic dinosaur wednesday addams squid game breaking bad walter white",
};
const GENEL_KELIME = new Set(
  "the and of with for figure figur figür bust büst statue sculpture heykel model stl 3d print printable pre supported presupported support unsupported destekli desteksiz wicked b3dserk pixel fan art version ver v1 v2 v3 full kit parts files file collection pack scale mm".split(" ")
);

export function adTemizle(ad, klasor) {
  let s = klasor ? ad : ad.replace(/\.(stl|3mf|obj|lys|chitubox|ctb|zip|rar|7z)$/i, "");
  s = s
    .replace(/@?pixel[_ ]3d[_ ]stl/gi, " ")
    .replace(/_*t\.me\W*\w+/gi, " ")
    .replace(/\((stl|\d{1,2})\)/gi, " ")
    .replace(/[_+]+/g, " ")
    .replace(/\b(stl|files?)\b/gi, " ")
    .replace(/\s*-\s*(copy|kopya)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return s.replace(/(^|\s)([a-zçğıöşü])/g, (m, a, b) => a + b.toLocaleUpperCase("tr"));
}

const kelimeler = (s) =>
  trLower(s)
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/[\s-]+/)
    .filter((w) => w.length >= 3 && !GENEL_KELIME.has(w));

/** Tek başına duran 3MF'lerin en çok bulunduğu raf (arşivden arşive adı değişir). */
function mf3Rafi(figs) {
  const n = new Map();
  for (const f of figs) if (f.tek && !f.missing && f.types["3mf"]) n.set(f.kategori, (n.get(f.kategori) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? PARCA_KAT;
}

/** İndirilen öğe için raf ve klasör adı önerisi. `figs` arşivdeki figürler. */
export function gelenOner(d, figs) {
  const temiz = adTemizle(d.name, d.folder);
  const kel = kelimeler(temiz);
  let enIyi = null,
    puan = 0;
  for (const f of figs) {
    if (f.parca || f.missing) continue;
    const fk = new Set(kelimeler(f.name + " " + (f.seri || "")));
    const ortak = kel.filter((w) => fk.has(w)).length;
    if (ortak > puan) {
      puan = ortak;
      enIyi = f;
    }
  }
  if (enIyi && puan >= 1) {
    const raf = enIyi.seri ? enIyi.kategori + "/" + enIyi.seri : enIyi.kategori;
    const fk = new Set(kelimeler(enIyi.name));
    const ayni = kel.length && kel.every((w) => fk.has(w));
    let ad = temiz;
    if (enIyi.seri) ad = ad.replace(new RegExp(enIyi.seri.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "").replace(/\s{2,}/g, " ").trim() || temiz;
    return {
      raf,
      folderId: enIyi.folder_id,
      // tek dosyalık kayıtla eşleşirse yanına (rafın kendisine) konur; klasör adı gerekmez
      ad: ayni ? (enIyi.tek ? "" : enIyi.rel.split("/").pop()) : ad,
      neden: ayni ? `“${enIyi.name}” figürüne eklenecek` : `“${enIyi.name}” ile benzer`,
    };
  }
  const kucuk = " " + trLower(temiz).replace(/[_\-]+/g, " ") + " ";
  for (const [kat, liste] of Object.entries(ANAHTAR_KELIME)) {
    for (const k of liste.split(" ")) if (k.length >= 3 && kucuk.includes(" " + k + " ")) return { raf: kat, ad: temiz, neden: `“${k}” kelimesinden tahmin` };
    for (const k of liste.match(/\b\w+ \w+\b/g) || []) if (kucuk.includes(" " + k + " ")) return { raf: kat, ad: temiz, neden: `“${k}” ifadesinden tahmin` };
  }
  if (!d.folder && /\.3mf$/i.test(d.name)) return { raf: mf3Rafi(figs), ad: "", neden: "3MF baskı projesi" };
  return { raf: "Diğer Figürler", ad: temiz, neden: "eşleşme bulunamadı, kendin seçebilirsin" };
}
