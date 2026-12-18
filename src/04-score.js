// STEP 4: product search + hard rules.
// The seller products go into a vector index (one point per product). Every
// buyer product is a query against it, plus an exact dictionary lookup.
// A pair survives only if at least one product matched; pairs that merely
// share a category are dropped. Survivors get a 0-100 match score.
import { config } from "./config.js";
import { writeJson, isMain, printTable } from "./lib/util.js";
import { productsOf } from "./lib/embed.js";
import { loadContext, scorePair, finalScore, describeHits } from "./lib/matching.js";
import { ProductIndex } from "./lib/products.js";

function ruleName(reason) {
  if (reason.startsWith("category-only")) return "category-only (dropped)";
  if (reason.startsWith("no product")) return "no product match";
  if (reason.includes("deliver")) return "region not served";
  if (reason.includes("MOQ")) return "volume below MOQ";
  if (reason.includes("lacks")) return "missing certification";
  return reason;
}

/** Vector search: which sellers have a product close to at least one product this buyer needs. */
function vectorCandidates(index, buyer, vectors) {
  const sellers = new Set();
  for (const need of productsOf(buyer)) {
    if (!vectors[need]) continue;
    for (const hit of index.search(vectors[need], { minScore: config.productMatch.vectorMin })) sellers.add(hit.payload.seller_id);
  }
  return sellers;
}

/** Dictionary search: sellers with a product of the same product type. */
function dictionaryCandidates(byType, buyer, dictionary) {
  const sellers = new Set();
  for (const need of productsOf(buyer)) for (const type of dictionary.typesOf(need)) for (const id of byType.get(type) ?? []) sellers.add(id);
  return sellers;
}

export async function run() {
  const ctx = loadContext();
  const buyers = Object.values(ctx.profiles.buyers);
  const sellers = Object.values(ctx.profiles.sellers);

  // Index every seller product once (this is what would live in Qdrant).
  const index = new ProductIndex();
  const byType = new Map();
  for (const s of sellers) {
    for (const product of productsOf(s)) {
      if (ctx.vectors[product]) index.upsert([{ vector: ctx.vectors[product], payload: { seller_id: s.id, product } }]);
      for (const type of ctx.dictionary.typesOf(product)) byType.set(type, [...(byType.get(type) ?? []), s.id]);
    }
  }

  const out = Object.fromEntries(sellers.map((s) => [s.id, []]));
  const rejections = {};
  let found = { both: 0, dictionary: 0, vector: 0 };
  let passing = 0;

  for (const buyer of buyers) {
    const viaVector = vectorCandidates(index, buyer, ctx.vectors);
    const viaDictionary = dictionaryCandidates(byType, buyer, ctx.dictionary);
    for (const seller of sellers) {
      const pair = scorePair(buyer, seller, ctx);
      if (!pair.passes) {
        const kind = ruleName(pair.failed[0]);
        rejections[kind] = (rejections[kind] ?? 0) + 1;
        continue;
      }
      // The full scan in scorePair and the two searches must agree; this guards the index.
      if (!viaVector.has(seller.id) && !viaDictionary.has(seller.id)) throw new Error(`search missed ${buyer.id}-${seller.id}`);
      if (viaVector.has(seller.id) && viaDictionary.has(seller.id)) found.both++;
      else if (viaDictionary.has(seller.id)) found.dictionary++;
      else found.vector++;
      out[seller.id].push({
        buyer_id: buyer.id,
        match: pair.match,
        match_score: finalScore(pair, null),
        strength: pair.strength,
        coverage: pair.coverage,
        business: pair.business,
        hits: pair.hits.map(({ need, offer, kind, similarity }) => ({ need, offer, kind, similarity: Number(similarity.toFixed(3)) })),
      });
      passing++;
    }
  }
  for (const id of Object.keys(out)) out[id].sort((a, b) => b.match - a.match);

  writeJson(config.paths.scores, { generated_at: new Date().toISOString(), sellers: out });

  const total = buyers.length * sellers.length;
  console.log(`Indexed ${index.size} seller products. Searched ${total.toLocaleString()} pairs.`);
  console.log(
    `${passing.toLocaleString()} pairs have a product match and pass the hard rules ` +
      `(found by both searches: ${found.both}, dictionary only: ${found.dictionary}, vector only: ${found.vector}).`,
  );
  console.log("Dropped because (first reason):");
  for (const [k, v] of Object.entries(rejections).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(26)} ${v}`);

  const thin = sellers.filter((s) => out[s.id].length < config.meetingsPerSeller);
  if (thin.length) {
    console.log(`\n⚠ ${thin.length} seller(s) have fewer than ${config.meetingsPerSeller} eligible buyers: ${thin.map((s) => s.id).join(", ")}`);
  }

  const example = sellers[0];
  console.log(`\nTop candidates for ${example.id} (${example.company_name}: ${productsOf(example).join(", ")}):`);
  printTable(out[example.id].slice(0, 5), [
    { label: "buyer", get: (r) => r.buyer_id },
    { label: "product match", get: (r) => describeHits(r.hits).slice(0, 80) },
    { label: "match", get: (r) => r.match_score },
  ]);
}

if (isMain(import.meta.url)) await run();
