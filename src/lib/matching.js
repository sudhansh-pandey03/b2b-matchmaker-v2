// The business logic, product first:
//   1. A pair is a candidate only if at least one buyer product matches a seller
//      product (exact dictionary type, or vector similarity >= cut-off).
//      Sharing a category alone is NOT enough ("drop category-only hits").
//   2. Hard rules: region, minimum order, certifications.
//   3. Match score 0-1 -> final score 0-100 (blended with the AI judge) -> band.
// The same functions serve both directions (seller -> buyers and buyer -> sellers).
import { config } from "../config.js";
import { readJson } from "./util.js";
import { dot, productsOf } from "./embed.js";
import { ProductDictionary } from "./products.js";

const toBase = (qty, unit) => (unit === "tonnes" ? [qty * 1000, "kg"] : [qty, unit]);

/** Hard rules. Any reason returned = this pair can never meet. */
export function hardFilters(buyer, seller) {
  const reasons = [];
  const served = seller.regions_served;
  if (!served.includes("Pan-India") && !served.includes(buyer.region)) {
    reasons.push(`seller doesn't deliver to ${buyer.region}`);
  }
  if (buyer.monthly_volume != null && seller.min_order_qty != null && buyer.unit && seller.unit) {
    const [vol, volUnit] = toBase(buyer.monthly_volume, buyer.unit);
    const [moq, moqUnit] = toBase(seller.min_order_qty, seller.unit);
    if (volUnit === moqUnit && vol < moq) {
      reasons.push(`buyer volume ${buyer.monthly_volume} ${buyer.unit} is below MOQ ${seller.min_order_qty} ${seller.unit}`);
    }
  }
  const missing = buyer.required_certifications.filter((c) => c !== "Other" && !seller.certifications.includes(c));
  if (missing.length) reasons.push(`seller lacks required ${missing.join(", ")}`);
  return reasons;
}

const BAND_RANK = { budget: 0, mid: 1, premium: 2 };
function bandFit(a, b) {
  if (!a || !b) return 0.5; // unknown: neutral
  const gap = Math.abs(BAND_RANK[a] - BAND_RANK[b]);
  return gap === 0 ? 1 : gap === 1 ? 0.5 : 0;
}

/**
 * For each product the buyer needs: the best seller product for it.
 * kind "exact"  = same dictionary product type (score 1)
 * kind "vector" = similarity >= config.productMatch.vectorMin (score = similarity)
 * kind "none"   = nothing the seller sells fits this need
 */
export function productHits(buyer, seller, ctx) {
  const offers = productsOf(seller);
  return productsOf(buyer).map((need) => {
    const needTypes = ctx.dictionary.typesOf(need);
    const needVec = ctx.vectors[need];
    let best = { need, offer: null, kind: "none", score: 0, similarity: 0 };
    for (const offer of offers) {
      const offerVec = ctx.vectors[offer];
      const similarity = needVec && offerVec ? dot(needVec, offerVec) : 0;
      const type = needTypes.find((t) => ctx.dictionary.typesOf(offer).includes(t));
      const hit = type
        ? { need, offer, kind: "exact", type, score: 1, similarity }
        : similarity >= config.productMatch.vectorMin
          ? { need, offer, kind: "vector", score: similarity, similarity }
          : null;
      if (hit && hit.score > best.score) best = hit;
    }
    return best;
  });
}

/** Score one buyer-seller pair. All parts are 0..1. */
export function scorePair(buyer, seller, ctx) {
  const hits = productHits(buyer, seller, ctx);
  const matched = hits.filter((h) => h.kind !== "none");
  const strength = Math.max(0, ...hits.map((h) => h.score)); // best single product match
  const coverage = hits.length ? matched.length / hits.length : 0; // share of the buyer's needs covered
  const product = 0.75 * strength + 0.25 * coverage;

  const industryFit = seller.industries_served.includes(buyer.industry) ? 1 : 0;
  const business = 0.5 * industryFit + 0.5 * bandFit(buyer.budget_band, seller.price_band);
  const match = config.weights.product * product + config.weights.business * business;

  const sharedCategory = buyer.categories_needed.some((c) => c !== "Other" && seller.categories_offered.includes(c));
  const failed = hardFilters(buyer, seller);
  if (matched.length === 0) {
    failed.unshift(sharedCategory ? "category-only: same category but no product match" : "no product match");
  }

  return {
    buyer_id: buyer.id,
    seller_id: seller.id,
    hits: matched,
    strength,
    coverage,
    business,
    match,
    sharedCategory,
    passes: failed.length === 0,
    failed,
  };
}

/** Final score 0-100: the AI judge's score blended with the match score (no judge = match only). */
export function finalScore(pair, judgement) {
  const matchPoints = 100 * pair.match;
  if (!judgement) return Math.round(matchPoints);
  return Math.round(config.finalBlend.judge * judgement.fit_score + config.finalBlend.match * matchPoints);
}

/** "High priority" | "Recommended" | "Needs review" | null (too weak to schedule). */
export function bandOf(score) {
  return config.bands.find((b) => score >= b.min)?.name ?? null;
}

/** Short human-readable evidence: "bottles for cough syrup ↔ HDPE bottles (dictionary)". */
export function describeHits(hits) {
  return hits
    .map((h) => `${h.need} ↔ ${h.offer} (${h.kind === "exact" ? "dictionary" : `similarity ${h.similarity.toFixed(2)}`})`)
    .join("; ");
}

export function loadContext() {
  const profiles = readJson(config.paths.profiles);
  const { vectors } = readJson(config.paths.embeddings);
  const taxonomy = readJson(config.paths.taxonomy, {});
  const dictionary = new ProductDictionary(taxonomy.products ?? []);
  const judgements = readJson(config.paths.judgements, {});
  return { profiles, vectors, dictionary, judgements };
}

function withFinal(ctx, pair) {
  const judgement = ctx.judgements[pair.seller_id]?.[pair.buyer_id] ?? null;
  const final = finalScore(pair, judgement);
  return { ...pair, judgement, final, band: bandOf(final) };
}

const byFinal = (a, b) => b.final - a.final;

/** Every buyer scored against one seller; passing pairs first, best first. */
export function rankBuyersForSeller(ctx, sellerId) {
  const seller = ctx.profiles.sellers[sellerId];
  if (!seller) throw new Error(`Unknown seller ${sellerId}`);
  const pairs = Object.values(ctx.profiles.buyers).map((b) => withFinal(ctx, scorePair(b, seller, ctx)));
  return { passing: pairs.filter((p) => p.passes).sort(byFinal), rejected: pairs.filter((p) => !p.passes) };
}

/** Every seller scored against one buyer: the reverse direction, same logic. */
export function rankSellersForBuyer(ctx, buyerId) {
  const buyer = ctx.profiles.buyers[buyerId];
  if (!buyer) throw new Error(`Unknown buyer ${buyerId}`);
  const pairs = Object.values(ctx.profiles.sellers).map((s) => withFinal(ctx, scorePair(buyer, s, ctx)));
  return { passing: pairs.filter((p) => p.passes).sort(byFinal), rejected: pairs.filter((p) => !p.passes) };
}
