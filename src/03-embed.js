// STEP 3: one embedding vector PER PRODUCT PHRASE (not per company), so a
// seller's other products can't blur a match. Identical phrases share one
// vector, and only phrases not embedded before are sent to the model.
import { config } from "./config.js";
import { readJson, writeJson, isMain } from "./lib/util.js";
import { embedTexts, productsOf } from "./lib/embed.js";

export async function run() {
  const profiles = readJson(config.paths.profiles);
  const old = readJson(config.paths.embeddings, null);
  const cache = old && old.model === config.embedModel && old.vectors ? old.vectors : {};

  const all = [...Object.values(profiles.buyers), ...Object.values(profiles.sellers)];
  const phrases = [...new Set(all.flatMap(productsOf))];
  const missing = phrases.filter((p) => !cache[p]);

  if (missing.length) {
    console.log(`Embedding ${missing.length} product phrases with ${config.embedModel} (first run downloads the model)...`);
    const fresh = await embedTexts(missing);
    missing.forEach((p, i) => (cache[p] = fresh[i]));
  }

  const vectors = Object.fromEntries(phrases.map((p) => [p, cache[p]]));
  writeJson(config.paths.embeddings, { model: config.embedModel, vectors });
  const empty = all.filter((p) => productsOf(p).length === 0);
  console.log(`Vectors ready: ${phrases.length} unique product phrases from ${all.length} companies (${missing.length} new).`);
  if (empty.length) {
    console.log(`⚠ ${empty.length} compan${empty.length === 1 ? "y lists" : "ies list"} no product, so nothing can match them: ${empty.map((p) => p.id).join(", ")}`);
  }
}

if (isMain(import.meta.url)) await run();
