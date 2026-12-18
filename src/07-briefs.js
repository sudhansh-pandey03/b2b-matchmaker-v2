// STEP 7 (optional): the LLM writes a brief + invite email for each scheduled
// meeting. It only sees the two profiles of that meeting, so it has nothing
// else to mix in. Usage: npm run briefs -- S-001 S-002   or   npm run briefs -- --all
import path from "node:path";
import { config } from "./config.js";
import { readJson, writeText, isMain, mapLimit, cliArgs, hasFlag } from "./lib/util.js";
import { askJson, printUsage, tryEach } from "./lib/llm.js";
import { briefSchema } from "./lib/schemas.js";

const SYSTEM = `You prepare meeting briefs for a seller attending a B2B matchmaking event.
For each scheduled meeting write: why this buyer is a good match, 3-4 talking points, and a short invite email from the seller to the buyer that mentions the date and slot.
Use only facts in the profiles. Do not promise prices, discounts, delivery dates or anything else that is not stated.`;

const strip = ({ id, summary, ...rest }) => rest;

function toMarkdown(seller, meetings, briefs) {
  const lines = [`# Meetings for ${seller.company_name} (${seller.id}), ${config.eventDate}`, ""];
  for (const m of meetings) {
    const b = briefs[m.buyer_id];
    lines.push(`## ${m.slot}: ${m.buyer} (${m.buyer_id})`, "");
    if (!b) {
      lines.push("_No brief generated._", "");
      continue;
    }
    lines.push(`**Why this match:** ${b.why_this_match}`, "", "**Talking points:**");
    for (const t of b.talking_points) lines.push(`- ${t}`);
    lines.push("", "**Invite email:**", "", ...b.invite_email.split("\n").map((l) => `> ${l}`), "");
  }
  return lines.join("\n");
}

function offlineBriefs(profiles, meetings) {
  return Object.fromEntries(
    meetings.map((m) => {
      const buyer = profiles.buyers[m.buyer_id];
      return [
        m.buyer_id,
        {
          why_this_match: `[offline template] Buyer needs ${buyer.products_needed.join(", ")}.`,
          talking_points: [`Their volume: ${buyer.monthly_volume ?? "?"} ${buyer.unit ?? ""}/month`, `Industry: ${buyer.industry}`],
          invite_email: `[offline template] Meeting on ${m.date} at ${m.slot}.`,
        },
      ];
    }),
  );
}

export async function run() {
  const profiles = readJson(config.paths.profiles);
  const { meetings } = readJson(config.paths.schedule);
  const sellerIds = hasFlag("all") ? [...new Set(meetings.map((m) => m.seller_id))] : cliArgs();
  if (sellerIds.length === 0) {
    console.log("Usage: npm run briefs -- S-001 [S-002 ...]   or   npm run briefs -- --all");
    return;
  }

  await mapLimit(sellerIds, config.concurrency, async (sellerId) => {
    const seller = profiles.sellers[sellerId];
    const mine = meetings.filter((m) => m.seller_id === sellerId);
    if (!seller || mine.length === 0) return console.log(`  ${sellerId}: no meetings scheduled`);

    let briefs;
    if (config.offline) briefs = offlineBriefs(profiles, mine);
    else {
      const prompt = [
        `SELLER:\n${JSON.stringify(strip(seller))}`,
        "",
        "MEETINGS:",
        ...mine.map((m) =>
          JSON.stringify({ buyer_id: m.buyer_id, date: m.date, slot: m.slot, product_match: m.products, match_reason: m.reason, buyer: strip(profiles.buyers[m.buyer_id]) }),
        ),
      ].join("\n");
      const result = await tryEach(sellerId, () =>
        askJson({ system: SYSTEM, prompt, schema: briefSchema(mine.map((m) => m.buyer_id)), effort: "low" }),
      );
      if (!result) return;
      briefs = Object.fromEntries(result.meetings.map((b) => [b.buyer_id, b]));
    }

    const file = path.join(config.paths.briefsDir, `${sellerId}.md`);
    writeText(file, toMarkdown(seller, mine, briefs));
    console.log(`  ${sellerId}: wrote data/briefs/${sellerId}.md`);
  });
  printUsage();
}

if (isMain(import.meta.url)) await run();
