// Récupère chaque jour les prix de la collection suivie et le catalogue des produits scellés.
// Sources : TCGdex (cartes) et fichiers publics Cardmarket (produits scellés).
import fs from "node:fs";

const DATA = "data";
const today = new Date().toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(`${DATA}/${f}`, "utf8")); } catch { return d; } };
const wr = (f, o) => fs.writeFileSync(`${DATA}/${f}`, JSON.stringify(o));

async function jget(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "pokecote-bot" } });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch {}
    await sleep(1500 * (i + 1));
  }
  return null;
}

fs.mkdirSync(DATA, { recursive: true });
const col = rd("collection.json", { cards: [], sealed: [] });
const hist = rd("history.json", { items: {} });
hist.items = hist.items || {};
const put = (key, v) => { (hist.items[key] = hist.items[key] || {})[today] = v; };

// 1) Produits scellés : catalogue + prix du jour (Cardmarket, EUR)
const BASE = "https://downloads.s3.cardmarket.com/productCatalog/";
const pg = await jget(BASE + "priceGuide/price_guide_6.json");
const pl = await jget(BASE + "productList/products_nonsingles_6.json");
const arr = (j, keys) => { if (!j) return []; if (Array.isArray(j)) return j; for (const k of keys) if (Array.isArray(j[k])) return j[k]; return []; };
const prices = new Map(arr(pg, ["priceGuides", "priceGuide", "products"]).map((p) => [p.idProduct, p]));
const prods = arr(pl, ["products", "product"]);
console.log(`Cardmarket : ${prods.length} produits scellés, ${prices.size} prix`);
if (prods.length) {
  wr("sealed.json", prods.map((p) => {
    const g = prices.get(p.idProduct) || {};
    return { i: p.idProduct, n: p.name, c: p.categoryName || "", t: g.trend ?? g.avg ?? null, a7: g.avg7 ?? null, a30: g.avg30 ?? null };
  }));
}
for (const pid of col.sealed || []) {
  const g = prices.get(pid);
  const t = g && (g.trend ?? g.avg);
  if (t != null) put("s:" + pid, { cm: t, e: [t, g.avg7, g.avg30].filter((x) => x > 0) });
}

// 2) Cartes : prix du jour via TCGdex (Cardmarket EUR + TCGplayer USD)
const pr = (d) => {
  const p = d.pricing || {}, cm = p.cardmarket, tp = p.tcgplayer, v = d.variants;
  const ho = !!(v && !Array.isArray(v) && v.holo && !v.normal);
  const pk = (o, k) => (ho ? (o[k + "-holo"] ?? o[k]) : (o[k] ?? o[k + "-holo"]));
  let e = [], cmT = null, u = [], tM = null;
  if (cm) {
    const t = pk(cm, "trend");
    cmT = t ?? pk(cm, "avg") ?? null;
    e = [t, pk(cm, "avg7"), pk(cm, "avg30")].filter((x) => x > 0);
  }
  if (tp) {
    const ks = Object.keys(tp).filter((k) => tp[k] && typeof tp[k] === "object");
    const k = ho && ks.includes("holo") ? "holo" : ks.includes("normal") ? "normal" : ks[0];
    if (k) { tM = tp[k].marketPrice ?? null; u = [tp[k].marketPrice, tp[k].midPrice].filter((x) => x > 0); }
  }
  return { cm: cmT, tcg: tM, e, u };
};
const cards = col.cards || [];
let idx = 0, ok = 0;
await Promise.all([0, 1, 2, 3, 4].map(async () => {
  while (idx < cards.length) {
    const c = cards[idx++];
    const d = await jget(`https://api.tcgdex.net/v2/${c.lang}/cards/${c.id}`);
    if (!d) continue;
    const p = pr(d);
    if (p.cm != null || p.tcg != null) { put(`c:${c.lang}:${c.id}`, p); ok++; }
  }
}));
console.log(`TCGdex : ${ok}/${cards.length} cartes mises à jour`);

hist.updated = today;
wr("history.json", hist);
