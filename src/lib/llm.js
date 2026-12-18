// One place that talks to the LLM (NVIDIA API, OpenAI-compatible chat completions).
// Every call returns JSON that already matches a Zod schema (structured outputs),
// so the rest of the code never parses free text.
import { z } from "zod";
import { config } from "../config.js";

export class LLMApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** POST to /chat/completions. Retries rate limits and server errors; stops the run on bad credentials. */
async function callLLM(body, attempts = 4) {
  const apiKey = process.env.NVIDIA_API_KEY;
  if (!apiKey) exitNoCredentials();
  const baseUrl = (process.env.NVIDIA_BASE_URL ?? "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "");

  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (attempt >= attempts) throw new LLMApiError(0, `network error: ${err.message}`);
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (res.ok) return res.json();

    const text = await res.text();
    if (res.status === 401 || res.status === 403) exitNoCredentials();
    if (RETRYABLE.has(res.status) && attempt < attempts) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt);
      continue;
    }
    throw new LLMApiError(res.status, text.slice(0, 500));
  }
}

function exitNoCredentials() {
  console.error(
    "\nNo valid NVIDIA credentials. Put NVIDIA_API_KEY in .env (see .env.example)." +
      "\nTo test without the LLM, add --offline.",
  );
  process.exit(1);
}

/** Pull the JSON object out of the reply (drops <think> blocks and ``` fences some models add). */
function extractJson(text) {
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/```(?:json)?/g, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end < start) throw new Error("LLM reply contained no JSON object");
  return JSON.parse(cleaned.slice(start, end + 1));
}

const totals = { calls: 0, input_tokens: 0, output_tokens: 0 };
export const usageTotals = () => ({ ...totals });

/**
 * Ask the LLM for JSON that matches `schema`.
 * @param {object} o
 * @param {string} o.system   stable instructions
 * @param {string} o.prompt   the per-call data
 * @param {import("zod").ZodType} o.schema
 * @param {"low"|"medium"|"high"} [o.effort]  sent as reasoning_effort
 */
export async function askJson({ system, prompt, schema, effort = "medium", maxTokens = 16000 }) {
  if (config.offline) throw new Error("askJson called in OFFLINE mode");

  const { $schema, ...jsonSchema } = z.toJSONSchema(schema);
  const response = await callLLM({
    model: config.model,
    max_tokens: maxTokens,
    temperature: 0.2,
    reasoning_effort: effort,
    messages: [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ],
    response_format: {
      type: "json_schema",
      json_schema: { name: "output", schema: jsonSchema, strict: true },
    },
  });

  totals.calls += 1;
  totals.input_tokens += response.usage?.prompt_tokens ?? 0;
  totals.output_tokens += response.usage?.completion_tokens ?? 0;

  const choice = response.choices?.[0];
  if (!choice) throw new Error("LLM returned no choices");
  if (choice.finish_reason === "length") {
    throw new Error("Response was cut off at max_tokens; raise maxTokens for this step");
  }
  if (choice.message?.refusal) throw new Error(`LLM declined this request: ${choice.message.refusal}`);

  const parsed = schema.safeParse(extractJson(choice.message?.content ?? ""));
  if (!parsed.success) throw new Error(`LLM output did not match the schema: ${parsed.error.message}`);
  return parsed.data;
}

/** Log the token usage of this run (handy for watching cost). */
export function printUsage() {
  if (totals.calls === 0) return;
  console.log(
    `LLM usage (${config.model}): ${totals.calls} calls, ${totals.input_tokens.toLocaleString()} input tokens, ${totals.output_tokens.toLocaleString()} output tokens`,
  );
}

/** Wrap a per-item LLM call so one failure is logged instead of stopping the whole batch. */
export async function tryEach(label, fn) {
  try {
    return await fn();
  } catch (err) {
    const msg = err instanceof LLMApiError ? `API error ${err.status}: ${err.message}` : err.message;
    console.error(`  ✗ ${label}: ${msg}`);
    return null;
  }
}
