// STEP 5: the AI reads the seller's product list next to each candidate
// buyer's product list (plus the product matches the search found) and gives
// a 0-100 score. It judges ONLY the candidates we give it, by id: buyer_id is an
// enum of the candidates, and the code double-checks every id, clamps scores and
// fills gaps. That is what stops hallucinated matches.
import { config } from "./config.js";
import { readJson, writeJson, isMain, mapLimit, hasFlag, cliArgs } from "./lib/util.js";
import { askJson, printUsage, tryEach } from "./lib/llm.js";
import { judgeSchema } from "./lib/schemas.js";

const SYSTEM = `You are a B2B matchmaking analyst. You get ONE seller and a list of candidate buyers, each with an id.
For every candidate, compare the buyer's product list with the seller's product list and score how worthwhile a sales meeting would be.
"search found" lists the product pairs a search engine matched; check them yourself, they can be wrong.

Rubric for fit_score (0-100):
- 85-100: the seller sells exactly a product the buyer needs, and volume, certifications and budget fit.
- 65-84: the seller sells what the buyer needs with minor gaps (a close variant, a different budget band, only some of the buyer's products).
- 40-64: a related product the buyer might use, but not what they asked for.
- 0-39: no product the buyer needs. Being in the same category or industry is NOT enough.

Rules:
- Judge only from the fields given. Do not assume facts that are not there.
- Assess every candidate exactly once, using its id.
- Each reason is one sentence naming the buyer product and the seller product that match (or saying none does).`;

const strip = ({ id, summary, ...rest }) => rest; // the id goes outside, the summary repeats other fields

/** @param candidates buyer profiles; each may carry .hits (the product matches the search found) */
export async function judgeSeller(seller, candidates) {
  const ids = candidates.map((c) => c.id);
  const found = (hits = []) => (hits.length ? hits.map((h) => `"${h.need}" ~ "${h.offer}"`).join("; ") : "nothing");
  const prompt = [
    `SELLER PRODUCTS: ${JSON.stringify(seller.products_offered)}`,
    `SELLER DETAILS: ${JSON.stringify(strip(seller))}`,
    "",
    "CANDIDATE BUYERS:",
    ...candidates.map(({ hits, ...b }) =>
      [`${b.id}:`, `  products needed: ${JSON.stringify(b.products_needed)}`, `  search found: ${found(hits)}`, `  details: ${JSON.stringify(strip(b))}`].join("\n"),
    ),
  ].join("\n");

  const result = await askJson({ system: SYSTEM, prompt, schema: judgeSchema(ids), effort: "medium" });

  // Never trust, always verify.
  const allowed = new Set(ids);
  const verdicts = {};
  for (const a of result.assessments) {
    if (!allowed.has(a.buyer_id) || verdicts[a.buyer_id]) continue; // unknown or duplicate id
    verdicts[a.buyer_id] = { fit_score: Math.round(Math.min(100, Math.max(0, a.fit_score))), reason: a.reason };
  }
  const missing = ids.filter((id) => !verdicts[id]);
  if (missing.length) console.log(`  ${seller.id}: judge skipped ${missing.join(", ")} (they keep the match score)`);
  return verdicts;
}

export async function run() {
  if (config.offline) {
    console.log("[offline] Skipping the AI step: final score = match score.");
    return;
  }

  const profiles = readJson(config.paths.profiles);
  const scores = readJson(config.paths.scores).sellers;
  const judgements = hasFlag("force") ? {} : readJson(config.paths.judgements, {});

  const only = cliArgs(); // optional: judge specific sellers, e.g. `npm run judge -- S-001`
  const sellerIds = (only.length ? only : Object.keys(scores)).filter((id) => only.length || !judgements[id]);
  if (sellerIds.length === 0) {
    console.log("All sellers already judged. Use --force to redo.");
    return;
  }

  console.log(`Judging top ${config.candidatesPerSeller} candidates for ${sellerIds.length} sellers with ${config.model}...`);
  let done = 0;
  await mapLimit(sellerIds, config.concurrency, async (sellerId) => {
    const candidates = scores[sellerId].slice(0, config.candidatesPerSeller).map((c) => ({ ...profiles.buyers[c.buyer_id], hits: c.hits }));
    if (candidates.length === 0) return;
    const verdicts = await tryEach(sellerId, () => judgeSeller(profiles.sellers[sellerId], candidates));
    if (verdicts) judgements[sellerId] = verdicts;
    if (++done % 10 === 0) {
      writeJson(config.paths.judgements, judgements);
      console.log(`  ${done}/${sellerIds.length}`);
    }
  });

  writeJson(config.paths.judgements, judgements);
  console.log(`Judgements saved for ${Object.keys(judgements).length} sellers.`);
  printUsage();
}

if (isMain(import.meta.url)) await run();
