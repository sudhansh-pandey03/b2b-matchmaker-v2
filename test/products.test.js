import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize, productHead, ProductDictionary, ProductIndex } from "../src/lib/products.js";
import { scorePair, finalScore, bandOf } from "../src/lib/matching.js";

const dictionary = new ProductDictionary([
  { name: "turmeric", aliases: ["turmeric", "haldi"] },
  { name: "bottles", aliases: ["bottles", "hdpe bottles"] },
  { name: "caps", aliases: ["caps", "closures"] },
  { name: "jars", aliases: ["jars"] },
  { name: "paracetamol", aliases: ["paracetamol", "paracitamol"] },
]);

test("normalize: lowercase, no punctuation, singular words", () => {
  assert.equal(normalize("Flip-top Caps & Closures!"), "flip top cap closure");
  assert.equal(normalize("Batteries, boxes"), "battery box");
});

test("dictionary: Hindi names, misspellings, and only the product part of the phrase", () => {
  assert.deepEqual(dictionary.typesOf("haldi for masala blending"), ["turmeric"]);
  assert.deepEqual(dictionary.typesOf("Paracitamol API 500 kg"), ["paracetamol"]);
  assert.equal(productHead("flip-top caps for shampoo bottles"), "flip top cap");
  assert.deepEqual(dictionary.typesOf("flip-top caps for shampoo bottles"), ["caps"], "a cap buyer is not a bottle buyer");
  assert.deepEqual(dictionary.typesOf("jarring machine"), [], "whole words only");
});

test("vector index: best first, threshold respected", () => {
  const index = new ProductIndex();
  index.upsert([
    { vector: [1, 0], payload: { id: "a" } },
    { vector: [0.6, 0.8], payload: { id: "b" } },
    { vector: [0, 1], payload: { id: "c" } },
  ]);
  assert.deepEqual(index.search([1, 0], { minScore: 0.5 }).map((h) => h.payload.id), ["a", "b"]);
});

// Two fake 2-d "embeddings": jars-like and bottles-like.
const vectors = {
  "jars for pickles": [1, 0],
  "PET jars": [0.98, 0.2],
  "bottles for cough syrup": [0, 1],
  "HDPE bottles": [0.1, 0.99],
  "glass containers": [0.7, 0.71],
};
const ctx = { dictionary, vectors };
const buyer = (products) => ({
  id: "B-1", region: "West", industry: "Food & Beverage", categories_needed: ["Plastic Packaging"], products_needed: products,
  monthly_volume: 5000, unit: "pieces", required_certifications: [], budget_band: "mid",
});
const seller = (products) => ({
  id: "S-1", regions_served: ["Pan-India"], categories_offered: ["Plastic Packaging"], products_offered: products,
  industries_served: ["Food & Beverage"], min_order_qty: 1000, unit: "pieces", certifications: [], price_band: "mid",
});

test("category-only pairs are dropped: same category, no product match", () => {
  const pair = scorePair(buyer(["bottles for cough syrup"]), seller(["PET jars"]), ctx);
  assert.equal(pair.passes, false);
  assert.match(pair.failed[0], /^category-only/);
});

test("exact dictionary hit and vector hit both count; one product is enough", () => {
  const exact = scorePair(buyer(["jars for pickles", "bottles for cough syrup"]), seller(["PET jars"]), ctx);
  assert.equal(exact.passes, true);
  assert.deepEqual(exact.hits.map((h) => h.kind), ["exact"]);
  assert.equal(exact.coverage, 0.5);

  const vector = scorePair(buyer(["glass containers"]), seller(["PET jars"]), ctx);
  assert.equal(vector.hits[0].kind, "vector"); // similarity 0.83, no shared dictionary type
});

test("0-100 score and bands", () => {
  const pair = scorePair(buyer(["jars for pickles"]), seller(["PET jars"]), ctx);
  assert.equal(finalScore(pair, null), 100);
  assert.equal(finalScore(pair, { fit_score: 50 }), 70); // 60% AI + 40% match
  assert.equal(bandOf(90), "High priority");
  assert.equal(bandOf(60), "Recommended");
  assert.equal(bandOf(45), "Needs review");
  assert.equal(bandOf(39), null);
});
