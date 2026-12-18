// Runs every step in order. Each step skips work it already did, so re-running
// after adding new companies only processes the new ones.
//   npm run pipeline              (real run, needs NVIDIA_API_KEY)
//   npm run pipeline -- --offline (free dry run on the sample data)
import fs from "node:fs";
import { config } from "./config.js";
import { run as sample } from "./generate-sample-data.js";
import { run as taxonomy } from "./01-taxonomy.js";
import { run as extract } from "./02-extract.js";
import { run as embed } from "./03-embed.js";
import { run as score } from "./04-score.js";
import { run as judge } from "./05-judge.js";
import { run as assign } from "./06-assign.js";

const steps = [
  ["1. Shared taxonomy + product dictionary", taxonomy],
  ["2. Extract profiles", extract],
  ["3. Embed every product (one vector per product)", embed],
  ["4. Dictionary + vector search, drop category-only, hard rules", score],
  ["5. AI reads both product lists, scores 0-100", judge],
  ["6. Bands + fair meeting allocation + time slots", assign],
];

console.log(`Mode: ${config.offline ? "OFFLINE (no LLM calls)" : `online, model ${config.model}`}\n`);

if (!fs.existsSync(config.paths.rawBuyers)) {
  console.log("== 0. No data/raw/ found: generating sample data ==");
  sample();
  console.log();
}

for (const [name, step] of steps) {
  console.log(`== ${name} ==`);
  await step();
  console.log();
}

console.log("Done. Next:");
console.log("  npm run query -- seller S-001");
console.log("  npm run query -- buyer B-010");
console.log("  npm run briefs -- S-001");
