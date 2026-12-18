// All tunable settings in one place.
import path from "node:path";
import { fileURLToPath } from "node:url";

// Load .env if present (Node 20.12+ has this built in, no dotenv needed).
try {
  process.loadEnvFile();
} catch {
  /* no .env file: rely on the real environment */
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// DATA_DIR lets you keep separate runs apart (e.g. DATA_DIR=data-live).
const dataDir = path.resolve(root, process.env.DATA_DIR ?? "data");

export const config = {
  // --- LLM ---
  model: process.env.NVIDIA_MODEL ?? "nvidia/nemotron-3.5-super-vl-120b-a12b",
  // OFFLINE mode runs the whole pipeline without calling the LLM:
  // extraction uses the sample generator's answer key and the judge step is skipped.
  // Use it to test the plumbing for free. Real data always needs the LLM.
  offline: process.env.OFFLINE === "1" || process.argv.includes("--offline"),
  concurrency: Number(process.env.LLM_CONCURRENCY ?? 5),

  // --- Embeddings (runs locally, no API key) ---
  // For Hindi/Hinglish raw text, the LLM already translates products to English
  // before embedding, so an English model is fine. Swap here if you need to.
  embedModel: process.env.EMBED_MODEL ?? "Xenova/all-MiniLM-L6-v2",

  // --- Matching rules (business logic) ---
  meetingsPerSeller: 5,
  maxMeetingsPerBuyer: 2, // 50 sellers x 5 = 250 meetings for 300 buyers: decide your cap here
  repeatMeetingPenalty: 15, // points (of 100) a buyer's 2nd meeting costs, so meetings spread to new buyers
  candidatesPerSeller: 15, // top-K by match score that the AI reads and scores

  // A pair is a candidate ONLY if a buyer product matches a seller product:
  // same product type in the dictionary, or vector similarity >= vectorMin.
  // 0.55 was measured on the sample data: it finds 52 of 57 true product matches
  // and lets in 6 wrong ones, which the AI step then scores low.
  productMatch: { vectorMin: 0.55 },

  weights: { product: 0.8, business: 0.2 }, // match score (0-1) before the AI step
  finalBlend: { judge: 0.6, match: 0.4 }, // final 0-100 = 60% AI score + 40% match score

  // Bands on the final 0-100 score. Below the last band a pair never becomes a meeting.
  // The optimizer fills every seller's slots from the best band down, so
  // "Needs review" meetings are booked only when a seller has nothing better;
  // they are flagged in the schedule, not sent to a person.
  bands: [
    { name: "High priority", min: 75 },
    { name: "Recommended", min: 55 },
    { name: "Needs review", min: 40 },
  ],

  // --- Scheduling ---
  eventDate: "2027-01-20",
  slots: ["10:00", "10:30", "11:00", "11:30", "12:00"],

  paths: {
    data: dataDir,
    rawBuyers: path.join(dataDir, "raw", "buyers.json"),
    rawSellers: path.join(dataDir, "raw", "sellers.json"),
    sampleTaxonomy: path.join(dataDir, "raw", "sample-taxonomy.json"),
    taxonomy: path.join(dataDir, "taxonomy.json"),
    profiles: path.join(dataDir, "profiles.json"),
    embeddings: path.join(dataDir, "embeddings.json"),
    scores: path.join(dataDir, "scores.json"),
    judgements: path.join(dataDir, "judgements.json"),
    schedule: path.join(dataDir, "schedule.json"),
    scheduleCsv: path.join(dataDir, "schedule.csv"),
    briefsDir: path.join(dataDir, "briefs"),
  },
};

if (config.slots.length < Math.max(config.meetingsPerSeller, config.maxMeetingsPerBuyer)) {
  throw new Error("config.slots must have at least as many slots as meetings per seller/buyer");
}
