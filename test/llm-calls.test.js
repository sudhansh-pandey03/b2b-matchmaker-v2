// Tests the real LLM-calling code against a fake local NVIDIA (OpenAI-style) API server:
// checks what we SEND (model, schema with enums, reasoning effort) and how we
// handle what comes BACK (validation, clamping, duplicates). Costs nothing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

let server;
let lastRequest;
let nextReply;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      lastRequest = { headers: req.headers, url: req.url, body: JSON.parse(body) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-test",
          object: "chat.completion",
          model: lastRequest.body.model,
          choices: [
            {
              index: 0,
              // Some models wrap JSON in a <think> block or a code fence: the client must cope.
              message: { role: "assistant", content: "<think>ok</think>\n```json\n" + JSON.stringify(nextReply) + "\n```" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
        }),
      );
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.NVIDIA_BASE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.NVIDIA_API_KEY = "test-key-not-real";
  delete process.env.NVIDIA_MODEL;
});

after(() => server.close());

const taxonomy = {
  categories: [{ name: "Plastic Packaging", description: "bottles, jars" }],
  industries: ["Pharmaceuticals"],
  certifications: ["ISO 9001"],
};

test("extraction sends a strict schema and returns the parsed profile", async () => {
  const { extractOne } = await import("../src/02-extract.js");
  nextReply = {
    company_name: "Om Pharma",
    city: "Indore",
    region: "Central",
    industry: "Pharmaceuticals",
    categories_needed: ["Plastic Packaging", "Plastic Packaging"],
    products_needed: ["bottles for cough syrup"],
    monthly_volume: 10000,
    unit: "pieces",
    required_certifications: ["ISO 9001"],
    budget_band: "mid",
    summary: "Pharma buyer in Indore.",
  };
  const profile = await extractOne("buyer", "Om Pharma, Indore. Need cough syrup bottles, 10k/month.", taxonomy);

  const body = lastRequest.body;
  assert.equal(lastRequest.url, "/chat/completions");
  assert.equal(lastRequest.headers.authorization, "Bearer test-key-not-real");
  assert.equal(body.model, "nvidia/nemotron-3.5-super-vl-120b-a12b");
  assert.equal(body.reasoning_effort, "low");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.response_format.type, "json_schema");
  const schemaText = JSON.stringify(body.response_format.json_schema.schema);
  assert.ok(schemaText.includes('"Plastic Packaging"') && schemaText.includes('"Other"'), "category enum is in the schema");

  assert.deepEqual(profile.categories_needed, ["Plastic Packaging"], "duplicates removed");
  assert.equal(profile.monthly_volume, 10000);
});

test("AI step: reads product lists; only candidate ids allowed; duplicates dropped; 0-100 clamped", async () => {
  const { judgeSeller } = await import("../src/05-judge.js");
  const seller = { id: "S-001", company_name: "Royal Polymers", products_offered: ["PET jars"] };
  const candidates = [
    { id: "B-001", company_name: "A", products_needed: ["jars for pickles"], hits: [{ need: "jars for pickles", offer: "PET jars" }] },
    { id: "B-002", company_name: "B" },
    { id: "B-003", company_name: "C" },
  ];
  nextReply = {
    assessments: [
      { buyer_id: "B-001", fit_score: 120, reason: "too high, gets clamped" },
      { buyer_id: "B-001", fit_score: 1, reason: "duplicate, ignored" },
      { buyer_id: "B-002", fit_score: 72.4, reason: "good fit" },
    ],
  };
  const verdicts = await judgeSeller(seller, candidates);

  const schemaText = JSON.stringify(lastRequest.body.response_format.json_schema.schema);
  for (const id of ["B-001", "B-002", "B-003"]) assert.ok(schemaText.includes(`"${id}"`), `${id} in the enum`);
  const sent = lastRequest.body.messages[1].content;
  assert.ok(!sent.includes('"id"'), "ids are given as labels, not repeated in the JSON");
  assert.ok(sent.includes('SELLER PRODUCTS: ["PET jars"]'), "the AI gets the seller's product list");
  assert.ok(sent.includes('search found: "jars for pickles" ~ "PET jars"'), "and the product matches the search found");

  assert.deepEqual(verdicts["B-001"], { fit_score: 100, reason: "too high, gets clamped" });
  assert.equal(verdicts["B-002"].fit_score, 72, "rounded to a whole 0-100 score");
  assert.equal(verdicts["B-003"], undefined, "missing candidate keeps hybrid score");
});
