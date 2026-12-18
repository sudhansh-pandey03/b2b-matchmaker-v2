// STEP 1: build ONE shared vocabulary (categories, industries, certifications,
// and the product dictionary)
// for both sides. The LLM reads every profile once and proposes it; after that
// it is frozen in data/taxonomy.json so every later step uses the same words.
import fs from "node:fs";
import { config } from "./config.js";
import { readJson, writeJson, isMain, hasFlag } from "./lib/util.js";
import { askJson, printUsage } from "./lib/llm.js";
import { taxonomySchema } from "./lib/schemas.js";

const SYSTEM = `You design the shared vocabulary for a B2B marketplace that matches buyers with sellers.
You will read every buyer and seller signup text. Propose:
- categories: 10-25 product categories. Each must be broad enough to group several companies and narrow enough that a buyer and seller in the same category can do business. Write a one-line description listing typical products.
- industries: the industries buyers work in and sellers serve.
- certifications: every certification mentioned, normalized to one spelling.
- products: the product dictionary. One entry per distinct product type (e.g. "paracetamol", "HDPE bottles"), with every other name the texts use for it: Hindi/Hinglish names ("haldi" for turmeric), abbreviations ("SS pipes"), common misspellings ("paracitamol"). Two products that a buyer could not swap for each other are separate entries.
Use English names even when the text is in Hindi or Hinglish. Do not invent things that no text mentions.`;

export async function run() {
  if (fs.existsSync(config.paths.taxonomy) && !hasFlag("force")) {
    console.log("Taxonomy already exists (frozen). Use --force to rebuild it.");
    return;
  }

  if (config.offline) {
    writeJson(config.paths.taxonomy, readJson(config.paths.sampleTaxonomy));
    console.log("[offline] Copied the sample taxonomy.");
    return;
  }

  const buyers = readJson(config.paths.rawBuyers);
  const sellers = readJson(config.paths.rawSellers);
  const corpus = [
    "BUYERS:",
    ...buyers.map((b) => `- ${b.raw_text}`),
    "",
    "SELLERS:",
    ...sellers.map((s) => `- ${s.raw_text}`),
  ].join("\n");

  console.log(`Asking the LLM to build the taxonomy from ${buyers.length + sellers.length} profiles...`);
  const taxonomy = await askJson({ system: SYSTEM, prompt: corpus, schema: taxonomySchema, effort: "medium" });
  writeJson(config.paths.taxonomy, taxonomy);
  console.log(
    `Saved ${taxonomy.categories.length} categories, ${taxonomy.industries.length} industries, ${taxonomy.certifications.length} certifications, ${taxonomy.products.length} product types.`,
  );
  printUsage();
}

if (isMain(import.meta.url)) await run();
