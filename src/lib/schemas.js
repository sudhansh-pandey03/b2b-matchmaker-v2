// Zod schemas = the contract between the LLM and the code.
// Every list field that the matching logic compares is an ENUM built from the
// shared taxonomy, so buyers and sellers are always described with the same words.
import { z } from "zod";

export const REGIONS = ["North", "South", "East", "West", "Central"];
export const SERVED_REGIONS = [...REGIONS, "Pan-India"];
export const UNITS = ["pieces", "kg", "tonnes", "meters", "liters", "units"];
export const BANDS = ["budget", "mid", "premium"];

export const taxonomySchema = z.object({
  categories: z
    .array(z.object({ name: z.string(), description: z.string() }))
    .describe("10-25 product/service categories that cover everything bought or sold. Short Title Case names."),
  industries: z.array(z.string()).describe("Industries the buyers belong to and sellers serve. Short Title Case names."),
  certifications: z.array(z.string()).describe("Certifications mentioned, normalized (e.g. 'ISO 9001', not 'ISO 9001:2015')."),
  products: z
    .array(
      z.object({
        name: z.string().describe("Standard English name of one product type, e.g. 'paracetamol'"),
        aliases: z.array(z.string()).describe("Every other name for it in the texts: Hindi/Hinglish names, abbreviations, misspellings"),
      }),
    )
    .describe("The product dictionary: one entry per distinct product type bought or sold"),
});

/** De-duplicates and adds "Other" so the model always has a valid choice. */
export function withOther(taxonomy) {
  const add = (arr) => [...new Set([...arr, "Other"])];
  return {
    categoryNames: add(taxonomy.categories.map((c) => c.name)),
    industries: add(taxonomy.industries),
    certifications: add(taxonomy.certifications), // "Other" is ignored by the hard filters
  };
}

export function buyerSchema(taxonomy) {
  const t = withOther(taxonomy);
  return z.object({
    company_name: z.string(),
    city: z.string(),
    region: z.enum(REGIONS).describe("Indian region of the city"),
    industry: z.enum(t.industries),
    categories_needed: z.array(z.enum(t.categoryNames)),
    products_needed: z.array(z.string()).describe("Short English phrases, one per product they need"),
    monthly_volume: z.number().nullable().describe("Monthly quantity if stated, else null"),
    unit: z.enum(UNITS).nullable(),
    required_certifications: z.array(z.enum(t.certifications)).describe("Only certifications they say are required"),
    budget_band: z.enum(BANDS).nullable(),
    summary: z.string().describe("One sentence in English"),
  });
}

export function sellerSchema(taxonomy) {
  const t = withOther(taxonomy);
  return z.object({
    company_name: z.string(),
    city: z.string(),
    region: z.enum(REGIONS).describe("Indian region of the city"),
    regions_served: z.array(z.enum(SERVED_REGIONS)).describe("Regions they deliver to; ['Pan-India'] if all of India"),
    categories_offered: z.array(z.enum(t.categoryNames)),
    products_offered: z.array(z.string()).describe("Short English phrases, one per product they sell"),
    industries_served: z.array(z.enum(t.industries)),
    min_order_qty: z.number().nullable().describe("Minimum order quantity if stated, else null"),
    unit: z.enum(UNITS).nullable(),
    certifications: z.array(z.enum(t.certifications)),
    price_band: z.enum(BANDS).nullable(),
    summary: z.string().describe("One sentence in English"),
  });
}

/** Judge output. buyer_id can ONLY be one of the candidates we sent: no invented companies. */
export function judgeSchema(candidateIds) {
  return z.object({
    assessments: z.array(
      z.object({
        buyer_id: z.enum(candidateIds),
        fit_score: z.number().describe("0-100, using the rubric"),
        reason: z.string().describe("One sentence naming the buyer product and the seller product that match"),
      }),
    ),
  });
}

export function briefSchema(buyerIds) {
  return z.object({
    meetings: z.array(
      z.object({
        buyer_id: z.enum(buyerIds),
        why_this_match: z.string(),
        talking_points: z.array(z.string()),
        invite_email: z.string().describe("Short, friendly email to the buyer. No placeholders except the slot time already given."),
      }),
    ),
  });
}
