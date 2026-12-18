// STEP 6: choose the meetings and give each a time slot. Pure code, no LLM:
// counting and calendar rules are exactly what LLMs get wrong.
//
//   source --(5 per seller)--> seller --(1, cost = -(score + band bonus))--> buyer --(N per buyer)--> sink
//
// Min-cost max-flow on this graph = as many meetings as possible (fair: every
// seller gets up to 5), then the best bands and scores, every limit respected.
// The band bonus means a "High priority" pair always wins over a "Recommended"
// one, and "Needs review" pairs are used only to fill slots nothing better can.
// Then edge colouring turns meetings into clash-free time slots.
import path from "node:path";
import { config } from "./config.js";
import { readJson, writeJson, writeText, isMain, printTable } from "./lib/util.js";
import { finalScore, bandOf, describeHits } from "./lib/matching.js";
import { MinCostFlow } from "./lib/mincostflow.js";
import { assignSlots } from "./lib/slots.js";

const SCALE = 100; // 0-100 scores -> integer costs
const bandBonus = (band) => 100 * (config.bands.length - 1 - config.bands.findIndex((b) => b.name === band));

export async function run() {
  const profiles = readJson(config.paths.profiles);
  const scores = readJson(config.paths.scores).sellers;
  const judgements = readJson(config.paths.judgements, {});

  const sellerIds = Object.keys(profiles.sellers);
  const buyerIds = Object.keys(profiles.buyers);
  const node = new Map();
  [...sellerIds, ...buyerIds].forEach((id, i) => node.set(id, i + 2));
  const SOURCE = 0;
  const SINK = 1;
  const graph = new MinCostFlow(node.size + 2);

  // Candidate edges: the AI-scored top-K per seller (in offline mode: top-K by match score).
  const edges = [];
  for (const sellerId of sellerIds) {
    graph.addEdge(SOURCE, node.get(sellerId), config.meetingsPerSeller, 0);
    for (const pair of (scores[sellerId] ?? []).slice(0, config.candidatesPerSeller)) {
      const judgement = judgements[sellerId]?.[pair.buyer_id] ?? null;
      const final = finalScore(pair, judgement);
      const band = bandOf(final);
      if (!band) continue; // below the lowest band: never a meeting
      const id = graph.addEdge(node.get(sellerId), node.get(pair.buyer_id), 1, -Math.round((final + bandBonus(band)) * SCALE));
      edges.push({ id, sellerId, buyerId: pair.buyer_id, final, band, pair, judgement });
    }
  }
  // A buyer's 2nd, 3rd... meeting costs a little extra, so meetings spread across more buyers.
  for (const buyerId of buyerIds) {
    for (let k = 0; k < config.maxMeetingsPerBuyer; k++) {
      graph.addEdge(node.get(buyerId), SINK, 1, Math.round(k * config.repeatMeetingPenalty * SCALE));
    }
  }

  const { flow } = graph.run(SOURCE, SINK);
  const chosen = edges.filter((e) => graph.flowOn(e.id) === 1);

  const slotIndex = assignSlots(
    chosen.map((e) => ({ a: e.sellerId, b: e.buyerId })),
    config.slots.length,
  );

  const meetings = chosen
    .map((e, i) => ({
      date: config.eventDate,
      slot: config.slots[slotIndex[i]],
      seller_id: e.sellerId,
      seller: profiles.sellers[e.sellerId].company_name,
      buyer_id: e.buyerId,
      buyer: profiles.buyers[e.buyerId].company_name,
      band: e.band,
      final_score: e.final,
      match_score: e.pair.match_score,
      ai_score: e.judgement?.fit_score ?? null,
      products: describeHits(e.pair.hits),
      reason: e.judgement?.reason ?? null,
    }))
    .sort((x, y) => x.seller_id.localeCompare(y.seller_id) || x.slot.localeCompare(y.slot));

  // --- stats ---
  const perSeller = Object.fromEntries(sellerIds.map((id) => [id, 0]));
  const perBuyer = Object.fromEntries(buyerIds.map((id) => [id, 0]));
  for (const m of meetings) {
    perSeller[m.seller_id]++;
    perBuyer[m.buyer_id]++;
  }
  const short = sellerIds.filter((id) => perSeller[id] < config.meetingsPerSeller);
  const buyerHistogram = {};
  for (const c of Object.values(perBuyer)) buyerHistogram[c] = (buyerHistogram[c] ?? 0) + 1;

  const stats = {
    meetings: flow,
    target: sellerIds.length * config.meetingsPerSeller,
    sellers_full: sellerIds.length - short.length,
    sellers_short: short.map((id) => ({
      id,
      meetings: perSeller[id],
      pass_rules: (scores[id] ?? []).length,
      above_min_score: edges.filter((e) => e.sellerId === id).length,
    })),
    by_band: Object.fromEntries(config.bands.map((b) => [b.name, meetings.filter((m) => m.band === b.name).length])),
    buyers_by_meeting_count: buyerHistogram,
    judged: Object.keys(judgements).length ? `yes (${Object.keys(judgements).length} sellers)` : "no (match score only)",
  };

  writeJson(config.paths.schedule, { generated_at: new Date().toISOString(), stats, meetings });
  const csvCell = (v) => `"${String(v ?? "").replaceAll('"', '""')}"`;
  const header = ["date", "slot", "seller_id", "seller", "buyer_id", "buyer", "band", "final_score", "match_score", "ai_score", "products", "reason"];
  writeText(config.paths.scheduleCsv, [header.join(","), ...meetings.map((m) => header.map((h) => csvCell(m[h])).join(","))].join("\n"));

  console.log(`Scheduled ${stats.meetings} of ${stats.target} meetings. AI-scored: ${stats.judged}.`);
  console.log(`By band: ${Object.entries(stats.by_band).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  console.log(`Sellers with all ${config.meetingsPerSeller} meetings: ${stats.sellers_full}/${sellerIds.length}`);
  for (const s of stats.sellers_short) {
    const busy = s.above_min_score - s.meetings;
    console.log(
      `  ⚠ ${s.id} got ${s.meetings}: ${s.pass_rules} buyers have a product match and pass the hard rules, ${s.above_min_score} score ${config.bands.at(-1).min}+` +
        (busy > 0 ? `, ${busy} already at their meeting limit` : ""),
    );
  }
  if (short.length) console.log("  Inspect one with: npm run query -- seller <id>");
  console.log(
    `Buyers by number of meetings: ${Object.entries(buyerHistogram)
      .sort()
      .map(([k, v]) => `${k} meeting(s): ${v}`)
      .join(", ")}`,
  );

  const first = sellerIds[0];
  console.log(`\nSchedule for ${first} (${profiles.sellers[first].company_name}):`);
  printTable(
    meetings.filter((m) => m.seller_id === first),
    [
      { label: "slot", get: (m) => m.slot },
      { label: "buyer", get: (m) => `${m.buyer_id} ${m.buyer}` },
      { label: "product match", get: (m) => m.products.slice(0, 70) },
      { label: "score", get: (m) => m.final_score },
      { label: "band", get: (m) => m.band },
    ],
  );
  console.log(`\nFull schedule: ${path.relative(process.cwd(), config.paths.scheduleCsv)}`);
}

if (isMain(import.meta.url)) await run();
