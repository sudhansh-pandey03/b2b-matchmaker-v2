import { test } from "node:test";
import assert from "node:assert/strict";
import { MinCostFlow } from "../src/lib/mincostflow.js";
import { assignSlots } from "../src/lib/slots.js";
import { hardFilters } from "../src/lib/matching.js";

function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

// Solve tiny assignment problems by brute force and compare with min-cost flow.
test("min-cost flow = brute force (max meetings, then max score)", () => {
  const rand = rng(7);
  for (let round = 0; round < 200; round++) {
    const S = 2 + Math.floor(rand() * 2);
    const B = 2 + Math.floor(rand() * 3);
    const sellerCap = 1 + Math.floor(rand() * 2);
    const buyerCap = 1 + Math.floor(rand() * 2);
    const edges = [];
    for (let s = 0; s < S; s++)
      for (let b = 0; b < B; b++) if (rand() < 0.6) edges.push({ s, b, score: Math.floor(rand() * 100) });
    if (edges.length > 12) edges.length = 12;

    let best = { count: 0, score: 0 };
    for (let mask = 0; mask < 1 << edges.length; mask++) {
      const ps = new Array(S).fill(0);
      const pb = new Array(B).fill(0);
      let count = 0;
      let score = 0;
      let ok = true;
      for (let i = 0; i < edges.length && ok; i++) {
        if (!(mask & (1 << i))) continue;
        const e = edges[i];
        if (++ps[e.s] > sellerCap || ++pb[e.b] > buyerCap) ok = false;
        count++;
        score += e.score;
      }
      if (ok && (count > best.count || (count === best.count && score > best.score))) best = { count, score };
    }

    const g = new MinCostFlow(2 + S + B);
    for (let s = 0; s < S; s++) g.addEdge(0, 2 + s, sellerCap, 0);
    for (let b = 0; b < B; b++) g.addEdge(2 + S + b, 1, buyerCap, 0);
    for (const e of edges) g.addEdge(2 + e.s, 2 + S + e.b, 1, -e.score);
    const { flow, cost } = g.run(0, 1);
    assert.equal(flow, best.count, `round ${round}: meeting count`);
    assert.equal(0 - cost + 0, best.score, `round ${round}: total score`); // +0 avoids -0 !== 0
  }
});

test("slots: nobody is double-booked, even with 5 meetings each", () => {
  const rand = rng(11);
  for (let round = 0; round < 100; round++) {
    const slots = 5;
    const meetings = [];
    const degS = {};
    const degB = {};
    const seen = new Set();
    for (let tries = 0; tries < 400; tries++) {
      const a = `S${Math.floor(rand() * 8)}`;
      const b = `B${Math.floor(rand() * 10)}`;
      if (seen.has(a + b) || (degS[a] ?? 0) >= slots || (degB[b] ?? 0) >= slots) continue;
      seen.add(a + b);
      degS[a] = (degS[a] ?? 0) + 1;
      degB[b] = (degB[b] ?? 0) + 1;
      meetings.push({ a, b });
    }
    const result = assignSlots(meetings, slots);
    const busy = new Set();
    meetings.forEach(({ a, b }, i) => {
      assert.ok(result[i] >= 0 && result[i] < slots);
      for (const who of [a, b]) {
        const key = `${who}@${result[i]}`;
        assert.ok(!busy.has(key), `${who} double-booked in slot ${result[i]}`);
        busy.add(key);
      }
    });
  }
});

test("hard rules: region, MOQ (with tonnes -> kg) and certifications", () => {
  const buyer = { region: "West", monthly_volume: 800, unit: "kg", required_certifications: ["FSSAI"] };
  const seller = { regions_served: ["West"], min_order_qty: 1, unit: "tonnes", certifications: ["FSSAI"] };
  assert.deepEqual(hardFilters(buyer, seller), ["buyer volume 800 kg is below MOQ 1 tonnes"]);
  assert.deepEqual(hardFilters({ ...buyer, monthly_volume: 1200 }, seller), []);
  assert.equal(hardFilters(buyer, { ...seller, min_order_qty: 0.5, regions_served: ["North"] }).length, 1);
  assert.equal(hardFilters(buyer, { ...seller, min_order_qty: 0.5, regions_served: ["Pan-India"], certifications: [] }).length, 1);
});
