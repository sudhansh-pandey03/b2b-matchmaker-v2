// Local web app for the pipeline: view the schedule, add buyers/sellers with a form,
// and run the pipeline from the browser.
//   npm run serve                      (uses DATA_DIR, default data/)
//   PowerShell: $env:DATA_DIR="data-live"; npm run serve
// No dependencies: Node's http module serves one page and a few JSON endpoints.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { readJson, writeJson } from "./lib/util.js";

const PORT = Number(process.env.PORT ?? 3001); // 3001 so it can run next to v1 (3000)
const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(here, "web", "index.html");
const SIDES = {
  buyer: { key: "buyers", prefix: "B", raw: config.paths.rawBuyers },
  seller: { key: "sellers", prefix: "S", raw: config.paths.rawSellers },
};

// ---------- pipeline runs (one at a time) ----------
const run = { running: false, log: "", exitCode: null, startedAt: null, finishedAt: null };

function startPipeline() {
  Object.assign(run, { running: true, log: "", exitCode: null, startedAt: new Date().toISOString(), finishedAt: null });
  const child = spawn(process.execPath, [path.join(here, "run-pipeline.js")], {
    cwd: path.resolve(here, ".."),
    env: { ...process.env, DATA_DIR: config.paths.data, OFFLINE: "" },
  });
  const append = (chunk) => {
    run.log += chunk.toString();
    if (run.log.length > 200_000) run.log = run.log.slice(-200_000);
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  child.on("close", (code) => Object.assign(run, { running: false, exitCode: code, finishedAt: new Date().toISOString() }));
  child.on("error", (err) => {
    append(`\n${err.message}\n`);
    Object.assign(run, { running: false, exitCode: -1, finishedAt: new Date().toISOString() });
  });
}

// ---------- companies added through the form ----------
function nextId(list, prefix) {
  const max = Math.max(0, ...list.map((r) => Number(String(r.id).split("-")[1]) || 0));
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}

/** Results for a changed buyer list are stale for every seller; a seller only affects itself. */
function invalidateJudgements(side, id) {
  const judgements = readJson(config.paths.judgements, null);
  if (!judgements) return;
  if (side === "buyer") writeJson(config.paths.judgements, {});
  else {
    delete judgements[id];
    writeJson(config.paths.judgements, judgements);
  }
}

function addCompany({ side, raw_text, fields }) {
  const s = SIDES[side];
  if (!s) throw httpError(400, "side must be buyer or seller");
  const text = String(raw_text ?? "").trim();
  if (text.length < 20) throw httpError(400, "Signup text is too short: describe the company in at least one sentence.");
  if (text.length > 4000) throw httpError(400, "Signup text is too long (max 4000 characters).");

  const list = readJson(s.raw, []);
  const id = nextId(list, s.prefix);
  list.push({ id, raw_text: text, source: "form", added_at: new Date().toISOString(), fields: fields ?? null });
  writeJson(s.raw, list);
  invalidateJudgements(side, id);
  return { id };
}

function deleteCompany(id) {
  const side = id.startsWith("B-") ? "buyer" : id.startsWith("S-") ? "seller" : null;
  if (!side) throw httpError(400, "Unknown id");
  const s = SIDES[side];
  const list = readJson(s.raw, []);
  const entry = list.find((r) => r.id === id);
  if (!entry) throw httpError(404, `${id} not found`);
  if (entry.source !== "form") throw httpError(400, "Only companies added through the form can be deleted here.");
  writeJson(s.raw, list.filter((r) => r.id !== id));

  const profiles = readJson(config.paths.profiles, null);
  if (profiles?.[s.key]?.[id]) {
    delete profiles[s.key][id];
    writeJson(config.paths.profiles, profiles);
  }
  invalidateJudgements(side, id);
  return { deleted: id };
}

function formCompanies() {
  const profiles = readJson(config.paths.profiles, { buyers: {}, sellers: {} });
  return Object.entries(SIDES).flatMap(([side, s]) =>
    readJson(s.raw, [])
      .filter((r) => r.source === "form")
      .map((r) => ({ side, id: r.id, raw_text: r.raw_text, added_at: r.added_at, profile: profiles[s.key]?.[r.id] ?? null })),
  );
}

// ---------- http ----------
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 100_000) throw httpError(413, "Request too large");
  }
  try {
    return JSON.parse(body || "{}");
  } catch {
    throw httpError(400, "Invalid JSON");
  }
}

function sendJson(res, status, data) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}

function notRunning() {
  if (run.running) throw httpError(409, "The pipeline is running: wait for it to finish.");
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const route = `${req.method} ${url.pathname}`;
  try {
    if (route === "GET /") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return fs.createReadStream(page).pipe(res);
    }
    if (route === "GET /api/info") {
      return sendJson(res, 200, {
        dataDir: path.relative(process.cwd(), config.paths.data),
        model: config.model,
        taxonomy: readJson(config.paths.taxonomy, null),
      });
    }
    if (route === "GET /api/schedule") return sendJson(res, 200, readJson(config.paths.schedule, null));
    if (route === "GET /api/profiles") return sendJson(res, 200, readJson(config.paths.profiles, null));
    if (route === "GET /api/companies") return sendJson(res, 200, formCompanies());
    if (route === "POST /api/companies") {
      notRunning();
      return sendJson(res, 201, addCompany(await readBody(req)));
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/companies/")) {
      notRunning();
      return sendJson(res, 200, deleteCompany(decodeURIComponent(url.pathname.slice("/api/companies/".length))));
    }
    if (route === "GET /api/run") return sendJson(res, 200, run);
    if (route === "POST /api/run") {
      notRunning();
      startPipeline();
      return sendJson(res, 202, run);
    }
    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    sendJson(res, err.status ?? 500, { error: err.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Showing ${path.relative(process.cwd(), config.paths.data)}/ at http://localhost:${PORT}`);
});
