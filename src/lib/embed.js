// Local sentence embeddings (no API key, runs on CPU). The model (~25 MB) is
// downloaded from Hugging Face on first use and cached after that.
import os from "node:os";
import path from "node:path";
import { pipeline, env } from "@huggingface/transformers";
import { config } from "../config.js";

// Keep the model cache on a short path. The default lives inside node_modules, and on
// Windows a deep project folder pushes it past the 260-character path limit.
env.cacheDir = process.env.EMBED_CACHE_DIR ?? path.join(os.homedir(), ".cache", "transformers-js");

let extractor;

/** @returns {Promise<number[][]>} one normalized vector per text */
export async function embedTexts(texts) {
  extractor ??= await pipeline("feature-extraction", config.embedModel, { dtype: "q8" });
  const vectors = [];
  for (let i = 0; i < texts.length; i += 32) {
    const out = await extractor(texts.slice(i, i + 32), { pooling: "mean", normalize: true });
    vectors.push(...out.tolist().map((v) => v.map((x) => Math.round(x * 1e6) / 1e6)));
  }
  return vectors;
}

/** The product phrases of a buyer (what it needs) or a seller (what it sells). */
export function productsOf(profile) {
  const list = "products_needed" in profile ? profile.products_needed : profile.products_offered;
  return (list ?? []).map((p) => String(p).trim()).filter(Boolean);
}

export const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
