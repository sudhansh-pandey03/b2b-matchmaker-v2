// How accurate is the LLM's extraction? Compares data/profiles.json with the
// answer key that the sample generator stored next to each raw text.
// Only works on sample data (your real data has no answer key).
import { config } from "./config.js";
import { readJson, isMain } from "./lib/util.js";

const norm = (s) => String(s ?? "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");
const same = (a, b) => norm(a) === norm(b);
const sameNumber = (a, b) => a === b;
const sameSet = (a, b) => {
  const A = new Set((a ?? []).map(norm));
  const B = new Set((b ?? []).map(norm));
  return A.size === B.size && [...A].every((x) => B.has(x));
};

const FIELDS = {
  buyers: {
    region: same,
    industry: same,
    monthly_volume: sameNumber,
    unit: same,
    required_certifications: sameSet,
    budget_band: same,
  },
  sellers: {
    region: same,
    regions_served: sameSet,
    industries_served: sameSet,
    min_order_qty: sameNumber,
    unit: same,
    certifications: sameSet,
    price_band: same,
  },
};
const CAT_KEY = { buyers: "categories_needed", sellers: "categories_offered" };

export function run() {
  const profiles = readJson(config.paths.profiles);
  const raw = {
    buyers: Object.fromEntries(readJson(config.paths.rawBuyers).map((r) => [r.id, r])),
    sellers: Object.fromEntries(readJson(config.paths.rawSellers).map((r) => [r.id, r])),
  };

  console.log("Field accuracy (LLM vs answer key):");
  for (const side of ["buyers", "sellers"]) {
    const ids = Object.keys(profiles[side]).filter((id) => raw[side][id]?._answer_key);
    for (const [field, eq] of Object.entries(FIELDS[side])) {
      const wrong = ids.filter((id) => !eq(profiles[side][id][field], raw[side][id]._answer_key[field]));
      const pct = ((100 * (ids.length - wrong.length)) / ids.length).toFixed(0);
      console.log(`  ${side.padEnd(8)} ${field.padEnd(24)} ${String(pct).padStart(3)}%  (${ids.length - wrong.length}/${ids.length})`);
      for (const id of wrong.slice(0, 2)) {
        console.log(
          `      ${id}: expected ${JSON.stringify(raw[side][id]._answer_key[field])}, got ${JSON.stringify(profiles[side][id][field])}`,
        );
      }
    }
  }

  // Category names are invented by the LLM's taxonomy, so they won't equal ours.
  // What matters for matching: do a buyer and a seller that SHOULD share a
  // category end up sharing one in the LLM's version?
  const buyers = Object.keys(profiles.buyers).filter((id) => raw.buyers[id]);
  const sellers = Object.keys(profiles.sellers).filter((id) => raw.sellers[id]);
  const truthCats = (side, id) => raw[side][id]._answer_key[CAT_KEY[side]];
  const llmCats = (side, id) => profiles[side][id][CAT_KEY[side]].filter((c) => c !== "Other");
  const overlaps = (a, b) => a.some((x) => b.includes(x));

  let should = 0;
  let found = 0;
  let shouldNot = 0;
  let falseOverlap = 0;
  const missed = [];
  for (const b of buyers) {
    for (const s of sellers) {
      const truth = overlaps(truthCats("buyers", b), truthCats("sellers", s));
      const llm = overlaps(llmCats("buyers", b), llmCats("sellers", s));
      if (truth) {
        should++;
        if (llm) found++;
        else missed.push(`${b} ${JSON.stringify(llmCats("buyers", b))} vs ${s} ${JSON.stringify(llmCats("sellers", s))}`);
      } else {
        shouldNot++;
        if (llm) falseOverlap++;
      }
    }
  }
  console.log("\nCategory agreement (what the matching depends on):");
  console.log(`  pairs that should share a category and do:   ${found}/${should}`);
  console.log(`  pairs that shouldn't, but the LLM says they do: ${falseOverlap}/${shouldNot}`);
  for (const m of missed.slice(0, 3)) console.log(`      missed: ${m}`);
}

if (isMain(import.meta.url)) run();
