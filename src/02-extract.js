// STEP 2: turn each messy signup text into a strict JSON profile.
// One company = one profile = one record. Nothing is chunked, so details from
// different companies can never get mixed together.
import { config } from "./config.js";
import { readJson, writeJson, isMain, mapLimit, hasFlag } from "./lib/util.js";
import { askJson, printUsage, tryEach } from "./lib/llm.js";
import { buyerSchema, sellerSchema } from "./lib/schemas.js";

function systemPrompt(side, taxonomy) {
  const cats = taxonomy.categories.map((c) => `- ${c.name}: ${c.description}`).join("\n");
  return `You convert a raw B2B ${side} signup text into a structured profile.
Rules:
- Use ONLY facts stated in the text. If something is not stated, use null or an empty list. Never guess numbers.
- Translate Hindi/Hinglish into English. Product phrases must be short and specific (e.g. "HDPE bottles for cough syrup").
- Pick categories, industries and certifications only from the allowed values. Use "Other" if nothing fits.
- Keep quantities in the unit the text uses.

Category guide:
${cats}`;
}

/** Light cleanup the model shouldn't have to think about. */
function normalize(profile) {
  for (const [key, value] of Object.entries(profile)) {
    if (Array.isArray(value)) profile[key] = [...new Set(value)];
  }
  const catKey = "categories_needed" in profile ? "categories_needed" : "categories_offered";
  if (profile[catKey].length === 0) profile[catKey] = ["Other"];
  return profile;
}

/** Extract a single raw text. Exported so query.js can profile a brand-new company. */
export async function extractOne(side, rawText, taxonomy) {
  const schema = side === "buyer" ? buyerSchema(taxonomy) : sellerSchema(taxonomy);
  const profile = await askJson({
    system: systemPrompt(side, taxonomy),
    prompt: `Raw ${side} text:\n"""\n${rawText}\n"""`,
    schema,
    effort: "low", // simple reading task: keep it fast and cheap
  });
  return normalize(profile);
}

export async function run() {
  const taxonomy = readJson(config.paths.taxonomy);
  const store = hasFlag("force") ? { buyers: {}, sellers: {} } : readJson(config.paths.profiles, { buyers: {}, sellers: {} });

  for (const [side, rawPath, key] of [
    ["buyer", config.paths.rawBuyers, "buyers"],
    ["seller", config.paths.rawSellers, "sellers"],
  ]) {
    const todo = readJson(rawPath).filter((r) => !store[key][r.id]); // resume: skip finished ones
    if (todo.length === 0) {
      console.log(`${key}: all profiles already extracted.`);
      continue;
    }

    if (config.offline) {
      for (const r of todo) store[key][r.id] = { id: r.id, ...r._answer_key };
      console.log(`[offline] ${key}: used the sample answer key for ${todo.length} profiles.`);
      continue;
    }

    console.log(`${key}: extracting ${todo.length} profiles with ${config.model}...`);
    let done = 0;
    await mapLimit(todo, config.concurrency, async (r) => {
      const profile = await tryEach(r.id, () => extractOne(side, r.raw_text, taxonomy));
      if (profile) store[key][r.id] = { id: r.id, ...profile };
      if (++done % 25 === 0) {
        writeJson(config.paths.profiles, store); // checkpoint so a crash doesn't lose work
        console.log(`  ${done}/${todo.length}`);
      }
    });
  }

  writeJson(config.paths.profiles, store);
  const nb = Object.keys(store.buyers).length;
  const ns = Object.keys(store.sellers).length;
  console.log(`Profiles saved: ${nb} buyers, ${ns} sellers. Re-run to retry any that failed.`);
  printUsage();
}

if (isMain(import.meta.url)) await run();
