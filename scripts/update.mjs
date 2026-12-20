// Met à jour chaque jour : catalogue des produits scellés (images, catégories, extensions, prix) + prix de la collection suivie.
// Sources : TCGCSV (données TCGplayer : noms, extensions, images, prix USD), fichiers publics Cardmarket (prix EUR), TCGdex (cartes).
import fs from "node:fs";

const DATA = "data";
const today = new Date().toISOString().slice(0, 10);
const UA = { "User-Agent": "pokecote-bot (github pages)" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(`${DATA}/${f}`, "utf8")); } catch { return d; } };
const wr = (f, o) => fs.writeFileSync(`${DATA}/${f}`, JSON.stringify(o));

async function jget(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch {}
    await sleep(1500 * (i + 1));
  }
  return null;
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); }));
}

fs.mkdirSync(DATA, { recursive: true });
const col = rd("collection.json", { cards: [], sealed: [] });
const hist = rd("history.json", { items: {} });
hist.items = hist.items || {};
const put = (key, v) => { (hist.items[key] = hist.items[key] || {})[today] = v; };

// ---------- classement des produits (noms anglais) -> catégorie française + format ----------
// c = catégorie, f = format de booster (loose | blister | sleeved), v = libellé affiché
function classify(name) {
  const x = name.toLowerCase();
  const out = (c, f = "", v = "") => ({ c, f, v });
  if (/code card|sleeves\b|binder|deck box|playmat|play mat|album|portfolio|dice|toploader|card box|storage|poster/.test(x)) return out("Autre");
  if (/\bcase\b/.test(x)) return out("Carton");
  if (/sleeved/.test(x)) return out("Booster", "sleeved", "Sous sachet");
  if (/build (&|and) battle/.test(x)) return out("Build & Battle");
  if (/booster bundle/.test(x)) return out("Lot de boosters");
  if (/booster box|booster display|\bdisplay\b/.test(x)) return out("Display");
  if (/elite trainer/.test(x)) return out("Coffret Dresseur d'élite", "", /pok[eé]mon center/.test(x) ? "Pokémon Center" : "");
  if (/(3|three)[- ]?pack/.test(x)) return out("Tripack");
  if (/(2|two|double)[- ]?pack/.test(x)) return out("Duopack");
  if (/blister/.test(x)) return /checklane|premium|promo|coin|figure|pin\b|collection|cards?\s*\+|\+\s*cards?/.test(x) ? out("Blister") : out("Booster", "blister", "Blister (sous carton)");
  if (/booster( pack)?\s*$|booster pack/.test(x)) return out("Booster", "loose", "En vrac");
  if (/\btin\b/.test(x)) return out("Tin");
  if (/\bdeck\b/.test(x)) return out("Deck");
  if (/collection|box|premium|chest|pin\b|figure/.test(x)) return out("Coffret / Collection");
  return out("Autre");
}
const nk = (n) => n.toLowerCase().replace(/pok[eé]mon/g, "").replace(/[^a-z0-9]+/g, "");
const cleanGroup = (n) => (n || "").replace(/^[A-Za-z0-9]{2,8}\s*:\s*/, "").trim();

// ---------- 1) TCGplayer via TCGCSV : produits scellés, extensions, images, prix USD ----------
const tcg = [];
const jp = {}; // "codeextension|numéro" -> prix USD (cartes japonaises)
for (const [cat, jp_flag] of [[3, 0], [85, 1]]) {
  const g = await jget(`https://tcgcsv.com/tcgplayer/${cat}/groups`);
  const groups = (g && g.results) || [];
  console.log(`TCGCSV catégorie ${cat} : ${groups.length} extensions`);
  const jp_cat = jp_flag === 1;
  await pool(groups, 4, async (gr) => {
    const [pr, px] = await Promise.all([
      jget(`https://tcgcsv.com/tcgplayer/${cat}/${gr.groupId}/products`),
      jget(`https://tcgcsv.com/tcgplayer/${cat}/${gr.groupId}/prices`),
    ]);
    if (!pr || !pr.results) return;
    const price = new Map();
    for (const r of (px && px.results) || []) {
      const cur = price.get(r.productId);
      if (r.marketPrice != null && (!cur || r.subTypeName === "Normal")) price.set(r.productId, r.marketPrice);
    }
    for (const p of pr.results) {
      const num = (p.extendedData || []).find((e) => e.name === "Number");
      if (num) { // carte à l'unité
        if (jp_cat) {
          const m = String(num.value).match(/(\d+)\s*\/\s*\d+/) || String(num.value).match(/(\d+)\s*$/);
          const mp = price.get(p.productId);
          if (m && mp > 0) {
            const key = String(gr.abbreviation || "").toLowerCase().replace(/[^a-z0-9]/g, "") + "|" + parseInt(m[1], 10);
            if (!(jp[key] > mp)) jp[key] = mp;
          }
        }
        continue;
      }
      tcg.push({
        tp: p.productId, n: p.name, u: price.get(p.productId) ?? null, j: jp_flag,
        g: cleanGroup(gr.name), ga: gr.abbreviation || "", d: (gr.publishedOn || "").slice(0, 10),
      });
    }
  });
}
console.log(`TCGplayer : ${tcg.length} produits scellés`);
if (!tcg.length) console.log("ATTENTION : aucun produit TCGplayer récupéré (tcgcsv.com injoignable ou format modifié ?)");
if (Object.keys(jp).length) { wr("jp_prices.json", jp); console.log(`Prix cartes japonaises : ${Object.keys(jp).length} entrées`); }

// ---------- 2) Cardmarket : catalogue + prix du jour (EUR) ----------
const BASE = "https://downloads.s3.cardmarket.com/productCatalog/";
const pg = await jget(BASE + "priceGuide/price_guide_6.json");
const pl = await jget(BASE + "productList/products_nonsingles_6.json");
const arr = (j, keys) => { if (!j) return []; if (Array.isArray(j)) return j; for (const k of keys) if (Array.isArray(j[k])) return j[k]; return []; };
const prices = new Map(arr(pg, ["priceGuides", "priceGuide", "products"]).map((p) => [p.idProduct, p]));
const prods = arr(pl, ["products", "product"]);
console.log(`Cardmarket : ${prods.length} produits scellés, ${prices.size} prix`);

// ---------- 3) fusion : un seul produit, avec image + prix EUR et USD ----------
let catalog = [];
if (prods.length || tcg.length) {
  const cm = prods.map((p) => {
    const g = prices.get(p.idProduct) || {};
    return { id: p.idProduct, n: p.name, k: nk(p.name), e: [g.trend ?? g.avg, g.avg7, g.avg30].filter((x) => x > 0) };
  });
  const byKey = new Map(cm.map((c) => [c.k, c]));
  const used = new Set();
  for (const t of tcg) {
    const k = nk(t.n);
    let c = byKey.get(k);
    if (!c && k.length >= 14) c = cm.find((x) => !used.has(x.id) && x.k.length >= 14 && (k.endsWith(x.k) || x.k.endsWith(k)));
    if (c) used.add(c.id);
    const name = c ? c.n : t.n, cl = classify(name);
    const e = { i: "t" + t.tp, n: name, c: cl.c, g: t.g, ga: t.ga, d: t.d, e: c ? c.e : [], u: t.u > 0 ? [t.u] : [] };
    if (cl.f) e.f = cl.f;
    const v = [cl.v, t.j ? "Japonais" : ""].filter(Boolean).join(" · ");
    if (v) e.v = v;
    if (c) e.m = c.id;
    catalog.push(e);
  }
  for (const c of cm) if (!used.has(c.id)) {
    const cl = classify(c.n), g = c.n.includes(":") ? c.n.split(":")[0].trim() : "";
    const e = { i: "c" + c.id, n: c.n, c: cl.c, g, ga: "", d: "", e: c.e, u: [] };
    if (cl.f) e.f = cl.f;
    if (cl.v) e.v = cl.v;
    catalog.push(e);
  }
  const seen = new Set();
  catalog = catalog.filter((o) => (seen.has(o.i) ? false : seen.add(o.i)));
  const old = rd("sealed.json", []);
  if (Array.isArray(old) && old.length > 200 && catalog.length < old.length * 0.5) {
    console.log(`ATTENTION : catalogue réduit (${catalog.length} contre ${old.length}) : l'ancien est conservé`);
    catalog = old;
  } else {
    wr("sealed.json", catalog);
    console.log(`Catalogue : ${catalog.length} produits écrits (${catalog.filter((o) => /^t/.test(o.i)).length} avec image)`);
  }
} else {
  catalog = rd("sealed.json", []);
}

// ---------- 4) produits scellés suivis (ids du catalogue : "t123" ou "c456") ----------
const byId = new Map(catalog.map((o) => [o.i, o]));
for (const o of catalog) if (o.m) byId.set("c" + o.m, o); // produit fusionné TCGplayer + Cardmarket
for (const raw of col.sealed || []) {
  const id = /^[tc]\d+$/.test(String(raw)) ? String(raw) : "c" + raw; // anciens ids numériques = Cardmarket
  const o = byId.get(id);
  if (o && (o.e.length || o.u.length)) put("s:" + id, { e: o.e, u: o.u });
}

// ---------- 5) cartes suivies (TCGdex) ----------
const pr = (d) => {
  const p = d.pricing || {}, cm = p.cardmarket, tp = p.tcgplayer, v = d.variants;
  const ho = !!(v && !Array.isArray(v) && v.holo && !v.normal);
  const pos = (x) => (x > 0 ? x : null);
  let e = [], cmT = null, u = [], tM = null;
  if (cm) {
    const b = (k) => pos(cm[k]) ?? pos(cm[k + "-holo"]); // bucket normal d'abord ("-holo" = reverse holo)
    cmT = b("trend") ?? b("avg") ?? null;
    e = [b("trend"), b("avg7"), b("avg30")].filter((x) => x > 0);
  }
  if (tp) {
    const ks = Object.keys(tp).filter((k) => tp[k] && typeof tp[k] === "object");
    const k = ho && ks.includes("holo") ? "holo" : ks.includes("normal") ? "normal" : ks[0];
    if (k) { tM = pos(tp[k].marketPrice); u = [tp[k].marketPrice, tp[k].midPrice].filter((x) => x > 0); }
  }
  return { cm: cmT, tcg: tM, e, u };
};
let ok = 0;
const cards = col.cards || [];
await pool(cards, 5, async (c) => {
  const d = await jget(`https://api.tcgdex.net/v2/${c.lang}/cards/${c.id}`);
  if (!d) return;
  const p = pr(d);
  if (p.cm != null || p.tcg != null) { put(`c:${c.lang}:${c.id}`, p); ok++; }
});
console.log(`TCGdex : ${ok}/${cards.length} cartes mises à jour`);

hist.updated = today;
wr("history.json", hist);
