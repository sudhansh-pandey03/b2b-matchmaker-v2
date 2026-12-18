// Ask the system questions. Same scoring as the pipeline, both directions.
import { config } from "./config.js";
import { readJson, cliArgs, flagValue, hasFlag, printTable } from "./lib/util.js";
import { loadContext, rankBuyersForSeller, rankSellersForBuyer, scorePair, finalScore, bandOf, describeHits } from "./lib/matching.js";
import { embedTexts, productsOf } from "./lib/embed.js";
import { extractOne } from "./02-extract.js";
import { printUsage } from "./lib/llm.js";

const USAGE = `Usage:
  npm run query -- seller S-001             best buyers for a seller
  npm run query -- buyer B-010              best sellers for a buyer
  npm run query -- pair S-001 B-010         full score breakdown for one pair
  npm run query -- new seller "We make HDPE bottles in Surat, MOQ 5000..."
  npm run query -- new buyer  "Pune pharma company, need syrup bottles..."
Options: --top 10   --rejected (also show why other companies were ruled out)`;

const top = Number(flagValue("top", 10));

function showRanking(ctx, ranking, otherSide) {
  const other = ctx.profiles[otherSide];
  const isBuyers = otherSide === "buyers";
  const idOf = (r) => (isBuyers ? r.buyer_id : r.seller_id);
  printTable(ranking.passing.slice(0, top), [
    { label: "#", get: (r) => ranking.passing.indexOf(r) + 1 },
    { label: "id", get: idOf },
    { label: "company", get: (r) => other[idOf(r)].company_name.slice(0, 28) },
    { label: "product match", get: (r) => describeHits(r.hits).slice(0, 60) },
    { label: "score", get: (r) => r.final },
    { label: "AI", get: (r) => r.judgement?.fit_score ?? "-" },
    { label: "band", get: (r) => r.band ?? "too weak" },
  ]);

  const reasons = ranking.passing.slice(0, top).filter((r) => r.judgement);
  if (reasons.length) {
    console.log("\nAI's reasons:");
    for (const r of reasons) console.log(`  ${idOf(r)}: ${r.judgement.reason}`);
  }

  const categoryOnly = ranking.rejected.filter((r) => r.failed[0].startsWith("category-only")).length;
  console.log(
    `\n${ranking.passing.length} have a product match and pass the hard rules; ${ranking.rejected.length} ruled out` +
      (categoryOnly ? ` (${categoryOnly} of them share only a category, no product).` : "."),
  );
  if (hasFlag("rejected")) {
    const shown = [...ranking.rejected].sort((a, b) => Number(b.sharedCategory) - Number(a.sharedCategory)).slice(0, top);
    for (const r of shown) console.log(`  ✗ ${idOf(r)} ${other[idOf(r)].company_name}: ${r.failed.join("; ")}`);
  }
}

function describe(p) {
  const isBuyer = "products_needed" in p;
  return isBuyer
    ? `${p.company_name}, ${p.city} (${p.region}). Needs: ${p.products_needed.join("; ") || "(no product listed)"}. ${p.monthly_volume ?? "?"} ${p.unit ?? ""}/month. Certs required: ${p.required_certifications.join(", ") || "none"}.`
    : `${p.company_name}, ${p.city}. Offers: ${p.products_offered.join("; ") || "(no product listed)"}. Delivers to: ${p.regions_served.join(", ")}. MOQ ${p.min_order_qty ?? "?"} ${p.unit ?? ""}. Certs: ${p.certifications.join(", ") || "none"}.`;
}

function showPair(ctx, sellerId, buyerId) {
  const seller = ctx.profiles.sellers[sellerId];
  const buyer = ctx.profiles.buyers[buyerId];
  if (!seller || !buyer) throw new Error("Usage: pair <seller id> <buyer id>");
  const s = scorePair(buyer, seller, ctx);
  console.log(`Seller ${sellerId}: ${describe(seller)}\nBuyer  ${buyerId}: ${describe(buyer)}\n`);

  console.log("Each product the buyer needs, and the closest seller product:");
  const offers = productsOf(seller);
  for (const need of productsOf(buyer)) {
    const hit = s.hits.find((h) => h.need === need);
    const sims = offers.map((o) => ({ o, sim: ctx.vectors[need] && ctx.vectors[o] ? ctx.vectors[need].reduce((t, x, i) => t + x * ctx.vectors[o][i], 0) : 0 }));
    const best = sims.sort((a, b) => b.sim - a.sim)[0];
    if (hit) console.log(`  ✓ "${need}" ↔ "${hit.offer}" (${hit.kind === "exact" ? "same product in the dictionary" : `vector similarity ${hit.similarity.toFixed(2)}`})`);
    else console.log(`  ✗ "${need}": no match${best ? ` (closest: "${best.o}", similarity ${best.sim.toFixed(2)}, needs ${config.productMatch.vectorMin})` : " (seller lists no product)"}`);
  }

  const j = ctx.judgements[sellerId]?.[buyerId] ?? null;
  const final = finalScore(s, j);
  console.log(`\nproduct strength ${s.strength.toFixed(2)}, coverage ${s.coverage.toFixed(2)}, business ${s.business.toFixed(2)} -> match score ${finalScore(s, null)}/100`);
  console.log(j ? `AI: ${j.fit_score}/100, ${j.reason}` : "AI: not scored (not in this seller's top candidates, or offline)");
  console.log(`Final ${final}/100 -> ${bandOf(final) ?? "below every band"}`);
  console.log(s.passes ? "Rules: all pass" : `Ruled out: ${s.failed.join("; ")}`);
  const meeting = readJson(config.paths.schedule, { meetings: [] }).meetings.find((m) => m.seller_id === sellerId && m.buyer_id === buyerId);
  console.log(meeting ? `Scheduled: ${meeting.date} ${meeting.slot} (${meeting.band})` : "Scheduled: no");
}

async function newCompany(ctx, side, text) {
  const otherSide = side === "seller" ? "buyers" : "sellers";
  let profile;
  if (config.offline) {
    // Without the LLM there is no product list, so the whole text is used as one product phrase.
    console.log("[offline] No LLM extraction: the raw text is matched as one product phrase, and no hard rules apply.\n");
    profile = side === "seller"
      ? { company_name: "NEW", products_offered: [text], categories_offered: [], industries_served: [], regions_served: ["Pan-India"], certifications: [], min_order_qty: null }
      : { company_name: "NEW", products_needed: [text], categories_needed: [], required_certifications: [], monthly_volume: null, region: "North" };
  } else {
    const taxonomy = readJson(config.paths.taxonomy);
    profile = await extractOne(side, text, taxonomy);
    console.log("LLM read it as:\n", JSON.stringify(profile, null, 2), "\n");
  }
  profile.id = "NEW";
  const phrases = productsOf(profile).filter((p) => !ctx.vectors[p]);
  (await embedTexts(phrases)).forEach((v, i) => (ctx.vectors[phrases[i]] = v));
  ctx.profiles[`${side}s`].NEW = profile;
  const ranking = side === "seller" ? rankBuyersForSeller(ctx, "NEW") : rankSellersForBuyer(ctx, "NEW");
  console.log(`Best ${otherSide} (match score; the AI step runs only in the pipeline):`);
  showRanking(ctx, ranking, otherSide);
  if (!config.offline) printUsage();
}

const [cmd, a, b] = cliArgs();
const ctx = loadContext();

if ((cmd === "seller" && a && !ctx.profiles.sellers[a]) || (cmd === "buyer" && a && !ctx.profiles.buyers[a])) {
  console.log(`Unknown ${cmd} id "${a}". Ids look like S-001 / B-001.`);
} else if (cmd === "seller" && a) {
  console.log(`${a}: ${describe(ctx.profiles.sellers[a])}\n`);
  showRanking(ctx, rankBuyersForSeller(ctx, a), "buyers");
} else if (cmd === "buyer" && a) {
  console.log(`${a}: ${describe(ctx.profiles.buyers[a])}\n`);
  showRanking(ctx, rankSellersForBuyer(ctx, a), "sellers");
} else if (cmd === "pair" && a && b) {
  showPair(ctx, a, b);
} else if (cmd === "new" && (a === "seller" || a === "buyer") && b) {
  await newCompany(ctx, a, b);
} else {
  console.log(USAGE);
}
