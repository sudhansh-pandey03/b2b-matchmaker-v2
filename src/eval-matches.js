// How many scheduled meetings are REAL product matches? Sample data only:
// the generator records which product each buyer needs and each seller sells
// (_truth), so we can count right and wrong meetings.
//   npm run eval:matches                       checks data/schedule.json
//   npm run eval:matches -- other/schedule.json   checks another schedule on the same data
import path from "node:path";
import { config } from "./config.js";
import { readJson, cliArgs, isMain } from "./lib/util.js";

const category = (productId) => productId.replace(/-\d+$/, "");

export function run() {
  const buyers = readJson(config.paths.rawBuyers);
  const sellers = readJson(config.paths.rawSellers);
  if (!buyers[0]?._truth) {
    console.log("These raw files have no _truth (real data). This check only works on sample data from `npm run data:sample`.");
    return;
  }
  const need = new Map(buyers.map((b) => [b.id, b._truth.product_ids]));
  const sell = new Map(sellers.map((s) => [s.id, new Set(s._truth.product_ids)]));
  const sellCats = new Map(sellers.map((s) => [s.id, new Set(s._truth.product_ids.map(category))]));

  const file = cliArgs()[0] ? path.resolve(cliArgs()[0]) : config.paths.schedule;
  const { meetings } = readJson(file);
  let right = 0;
  let categoryOnly = 0;
  let wrong = 0;
  const examples = [];
  for (const m of meetings) {
    const needs = need.get(m.buyer_id);
    if (needs.some((p) => sell.get(m.seller_id).has(p))) right++;
    else {
      if (needs.some((p) => sellCats.get(m.seller_id).has(category(p)))) categoryOnly++;
      else wrong++;
      if (examples.length < 5) {
        const b = buyers.find((x) => x.id === m.buyer_id)._answer_key.products_needed.join("; ");
        const s = sellers.find((x) => x.id === m.seller_id)._answer_key.products_offered.join("; ");
        examples.push(`  ${m.seller_id} sells "${s}" / ${m.buyer_id} needs "${b}"`);
      }
    }
  }
  const pct = (n) => `${((100 * n) / meetings.length).toFixed(0)}%`;
  console.log(`${path.relative(process.cwd(), file)}: ${meetings.length} meetings`);
  console.log(`  real product match:            ${right} (${pct(right)})`);
  console.log(`  same category, wrong product:  ${categoryOnly} (${pct(categoryOnly)})`);
  console.log(`  nothing in common:             ${wrong} (${pct(wrong)})`);
  if (examples.length) console.log(`Examples of meetings that are not a product match:\n${examples.join("\n")}`);
}

if (isMain(import.meta.url)) run();
