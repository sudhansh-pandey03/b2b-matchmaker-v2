// Creates realistic fake data: 300 buyers + 50 sellers as messy free text,
// like what people type into a signup form.
//
// Each record also carries:
//   _answer_key  the correct structured profile (OFFLINE mode uses it instead of the LLM)
//   _truth       which products really match (used only by `npm run eval:matches`)
// Your real data needs just { id, raw_text }.
import path from "node:path";
import { config } from "./config.js";
import { writeJson, isMain } from "./lib/util.js";

const BUYERS = Number(process.env.SAMPLE_BUYERS ?? 300);
const SELLERS = Number(process.env.SAMPLE_SELLERS ?? 50);
// For a small test, put everyone in fewer categories so sellers still find buyers.
const CATEGORY_COUNT = Number(process.env.SAMPLE_CATEGORIES ?? Infinity);

// Seeded random so every run produces the same data.
function rng(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(42);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];
const pickN = (arr, n) => [...arr].sort(() => rand() - 0.5).slice(0, Math.min(n, arr.length));
const between = (lo, hi, step = 100) => Math.round((lo + rand() * (hi - lo)) / step) * step;

// Each product: [what a seller calls it, how a buyer asks for it, ...dictionary aliases].
// The aliases feed the "exact dictionary" (Hindi names, abbreviations, spellings).
// Some buyer phrasings share no alias with the seller's ("battery backup" vs
// "lithium battery packs"): only the vector search can find those.
const CATEGORIES = [
  {
    name: "Plastic Packaging", word: "Polymers", unit: "pieces", moq: [2000, 20000], vol: [3000, 60000],
    certs: ["ISO 9001", "BIS"], industries: ["Pharmaceuticals", "Food & Beverage", "FMCG", "Automotive"],
    products: [
      ["HDPE bottles", "bottles for cough syrup", "bottles", "hdpe bottles", "pet bottles"],
      ["PET jars", "jars for pickles and chutneys", "jars"],
      ["LDPE pouches", "stand-up pouches for namkeen", "pouches"],
      ["plastic caps and closures", "flip-top caps for shampoo bottles", "caps", "closures"],
      ["blow-moulded jerry cans", "5-litre cans for lubricant oil", "cans", "jerry cans"],
    ],
  },
  {
    name: "Corrugated Boxes", word: "Packaging", unit: "pieces", moq: [1000, 10000], vol: [2000, 50000],
    certs: ["FSC", "ISO 9001"], industries: ["E-commerce", "Handicrafts", "Footwear", "Engineering"],
    products: [
      ["3-ply corrugated boxes", "corrugated boxes for e-commerce orders", "corrugated boxes"],
      ["5-ply export cartons", "export cartons for handicrafts", "export cartons"],
      ["die-cut mailer boxes", "printed boxes for shoe packaging", "mailer boxes"],
      ["heavy-duty cartons", "heavy-duty cartons for machine parts", "heavy-duty cartons"],
    ],
  },
  {
    name: "Labels & Printing", word: "Printers", unit: "pieces", moq: [5000, 50000], vol: [5000, 200000],
    certs: ["FSC", "ISO 9001"], industries: ["Food & Beverage", "Pharmaceuticals", "E-commerce", "FMCG"],
    products: [
      ["self-adhesive labels", "sticker labels for honey jars", "self-adhesive labels", "sticker labels"],
      ["shrink sleeves", "shrink sleeves for juice bottles", "shrink sleeves"],
      ["barcode labels", "barcode stickers for warehouse inventory", "barcode labels", "barcode stickers"],
      ["printed mono cartons", "printed cartons for medicine strips", "mono cartons", "printed cartons"],
    ],
  },
  {
    name: "Pharma Ingredients", word: "Lifesciences", unit: "kg", moq: [50, 500], vol: [100, 3000],
    certs: ["WHO-GMP", "ISO 9001"], industries: ["Pharmaceuticals", "Nutraceuticals"],
    products: [
      ["paracetamol API", "bulk paracetamol for tablet manufacturing", "paracetamol", "paracitamol", "acetaminophen"],
      ["microcrystalline cellulose", "MCC binder for tablet compression", "microcrystalline cellulose", "mcc"],
      ["pharma-grade lactose", "lactose filler for dry syrups", "lactose"],
      ["empty hard gelatin capsules", "empty capsules size 0", "empty capsules", "gelatin capsules"],
    ],
  },
  {
    name: "Industrial Chemicals", word: "Chemicals", unit: "kg", moq: [200, 2000], vol: [500, 10000],
    certs: ["ISO 9001", "ISO 14001"], industries: ["Textiles", "Paints & Coatings", "FMCG", "Engineering"],
    products: [
      ["caustic soda flakes", "alkali for soap making", "caustic soda", "alkali", "sodium hydroxide"],
      ["industrial solvents", "thinner solvent for paints", "solvent", "thinner"],
      ["reactive textile dyes", "dyes for cotton fabric dyeing", "dyes"],
      ["water treatment chemicals", "effluent treatment chemicals for our dye house", "water treatment chemicals", "effluent treatment chemicals"],
    ],
  },
  {
    name: "Textiles & Fabrics", word: "Textiles", unit: "meters", moq: [1000, 5000], vol: [2000, 40000],
    certs: ["OEKO-TEX", "ISO 9001"], industries: ["Apparel", "Retail", "Education"],
    products: [
      ["cotton greige fabric", "cotton fabric for kurtis", "cotton fabric", "greige fabric"],
      ["polyester blended fabric", "poly-cotton fabric for school uniforms", "polyester blended fabric", "poly-cotton fabric"],
      ["denim fabric", "denim for jeans production", "denim"],
      ["non-woven fabric", "non-woven material for carry bags", "non-woven"],
    ],
  },
  {
    name: "Steel & Metal Fabrication", word: "Engineering", unit: "kg", moq: [500, 5000], vol: [1000, 30000],
    certs: ["ISO 9001"], industries: ["Engineering", "Food & Beverage", "Construction", "Automotive"],
    products: [
      ["MS sheet metal enclosures", "metal enclosures for control panels", "metal enclosures"],
      ["stainless steel pipes", "SS pipes for a dairy plant", "stainless steel pipes", "ss pipes"],
      ["CNC machined parts", "precision machined shafts", "machined parts", "machined shafts"],
      ["structural steel sections", "steel structure for a warehouse shed", "structural steel", "steel structure"],
    ],
  },
  {
    name: "Electrical Components", word: "Electricals", unit: "pieces", moq: [500, 5000], vol: [1000, 20000],
    certs: ["BIS", "ISO 9001", "CE"], industries: ["Construction", "Automotive", "Electronics", "Engineering"],
    products: [
      ["copper wires and cables", "house wiring cables for apartment projects", "cables", "wires"],
      ["MCBs and switchgear", "circuit breakers for panel boards", "mcb", "switchgear", "circuit breakers"],
      ["PCB assemblies", "assembled PCBs for smart meters", "pcb assemblies", "assembled pcbs"],
      ["wiring harnesses", "wiring harness for two-wheelers", "wiring harness"],
    ],
  },
  {
    name: "LED Lighting", word: "Lighting", unit: "pieces", moq: [200, 2000], vol: [300, 10000],
    certs: ["BIS", "CE"], industries: ["Construction", "Government", "Retail", "Engineering"],
    products: [
      ["LED panel lights", "ceiling lights for offices", "panel lights", "ceiling lights"],
      ["LED street lights", "street lights for a municipal project", "street lights"],
      ["LED bulbs", "bulbs for a retail chain", "bulbs"],
      ["high-bay industrial lights", "lighting for a factory shed", "high-bay"],
    ],
  },
  {
    name: "Solar Equipment", word: "Solar", unit: "units", moq: [10, 100], vol: [20, 1000], step: 10,
    certs: ["BIS", "IEC"], industries: ["Construction", "Telecom", "Engineering", "Government"],
    products: [
      ["mono PERC solar panels", "rooftop solar panels for our factory", "solar panels", "solar modules"],
      ["solar inverters", "inverters for solar EPC projects", "inverters"],
      ["solar mounting structures", "mounting structures for a ground-mount plant", "mounting structures"],
      ["lithium battery packs", "battery backup for telecom towers", "battery packs", "lithium batteries"],
    ],
  },
  {
    name: "Spices & Agri Produce", word: "Agro", unit: "kg", moq: [500, 5000], vol: [1000, 20000],
    certs: ["FSSAI", "Organic"], industries: ["Food & Beverage", "Hospitality", "Retail", "Export"],
    products: [
      ["turmeric powder", "haldi for masala blending", "turmeric", "haldi"],
      ["whole red chilli", "lal mirch for our spice brand", "red chilli", "lal mirch"],
      ["basmati rice", "rice for a restaurant chain", "rice", "chawal"],
      ["cumin seeds", "jeera for export packing", "cumin", "jeera"],
    ],
  },
  {
    name: "Food Ingredients", word: "Foods", unit: "kg", moq: [200, 3000], vol: [500, 15000],
    certs: ["FSSAI", "ISO 22000"], industries: ["Food & Beverage", "Hospitality", "FMCG", "Nutraceuticals"],
    products: [
      ["refined edible oil in bulk", "refined oil for frying snacks", "edible oil", "refined oil"],
      ["sugar and jaggery", "jaggery for health bars", "jaggery", "gur"],
      ["skimmed milk powder", "milk powder for sweets", "milk powder"],
      ["natural food colours", "natural colours for bakery items", "food colours", "natural colours"],
    ],
  },
  {
    name: "Office Furniture", word: "Furnishings", unit: "pieces", moq: [20, 100], vol: [30, 600], step: 10,
    certs: ["BIFMA", "ISO 9001"], industries: ["IT Services", "BPO", "Banking", "Education"],
    products: [
      ["ergonomic office chairs", "chairs for a new IT office", "chairs"],
      ["modular workstations", "workstations for a 200-seat BPO", "workstations"],
      ["conference tables", "meeting room tables", "conference tables"],
      ["steel storage cabinets", "filing cabinets for bank branches", "cabinets"],
    ],
  },
  {
    name: "IT Hardware", word: "Infotech", unit: "units", moq: [10, 50], vol: [20, 500], step: 10,
    certs: ["BIS", "ISO 9001"], industries: ["IT Services", "Education", "Retail", "Engineering"],
    products: [
      ["business laptops", "laptops for employees", "laptops"],
      ["network switches and routers", "campus wifi networking", "routers", "network switches"],
      ["CCTV cameras", "CCTV for factory security", "cctv"],
      ["POS terminals and barcode scanners", "billing machines for our stores", "pos terminals", "barcode scanners"],
    ],
  },
];
for (const c of CATEGORIES) {
  const slug = c.name.toLowerCase().replace(/[^a-z]+/g, "-");
  c.items = c.products.map(([offer, need, ...aliases], k) => ({ id: `${slug}-${k}`, offer, need, aliases }));
}

const CATS = CATEGORIES.slice(0, CATEGORY_COUNT);

const CITIES = {
  North: ["Delhi", "Noida", "Gurugram", "Ludhiana", "Jaipur", "Lucknow", "Chandigarh"],
  West: ["Mumbai", "Pune", "Ahmedabad", "Surat", "Vadodara", "Rajkot", "Daman"],
  South: ["Bengaluru", "Chennai", "Hyderabad", "Coimbatore", "Kochi"],
  East: ["Kolkata", "Bhubaneswar", "Patna", "Guwahati"],
  Central: ["Indore", "Bhopal", "Nagpur", "Raipur"],
};
const REGIONS = Object.keys(CITIES);
const BANDS = ["budget", "mid", "premium"];
const PREFIXES = ["Shree", "Om", "Apex", "Navya", "Sai", "Kaveri", "Trident", "Sunrise", "Bharat", "Ganga", "Vertex", "Lotus",
  "Arihant", "Mahalaxmi", "Zenith", "Orbit", "Pioneer", "Swastik", "Royal", "Krishna", "Nova", "Pearl", "Eastern", "Prime", "Unity"];
const SUFFIXES = ["Pvt Ltd", "LLP", "Industries", "Enterprises", "& Co."];
const BUYER_WORD = {
  Pharmaceuticals: "Pharma", "Food & Beverage": "Foods", FMCG: "Consumer Products", Automotive: "Auto", "E-commerce": "Retail Online",
  Handicrafts: "Crafts", Footwear: "Footwear", Engineering: "Engineers", Nutraceuticals: "Wellness", Textiles: "Mills",
  "Paints & Coatings": "Paints", Apparel: "Fashions", Retail: "Retail", Education: "Education Trust", Construction: "Builders",
  Electronics: "Electronics", Government: "Infra Projects", Telecom: "Telecom", Hospitality: "Hospitality", Export: "Exports",
  "IT Services": "Technologies", BPO: "Business Services", Banking: "Finance",
};

const usedNames = new Set();
function companyName(word) {
  for (;;) {
    const name = `${pick(PREFIXES)} ${word} ${pick(SUFFIXES)}`;
    if (!usedNames.has(name)) {
      usedNames.add(name);
      return name;
    }
  }
}
const list = (items) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
const qty = (n, unit) => `${n.toLocaleString("en-IN")} ${unit}`;

function makeBuyer(i) {
  const primary = CATS[i % CATS.length]; // spread buyers evenly
  const others = CATS.filter((c) => c !== primary);
  const cats = rand() < 0.2 && others.length ? [primary, pick(others)] : [primary];
  const industry = pick(primary.industries);
  const region = pick(REGIONS);
  const city = pick(CITIES[region]);
  const items = cats.flatMap((c, k) => pickN(c.items, k === 0 && rand() < 0.4 ? 2 : 1));
  const needs = items.map((x) => x.need);
  const volume = between(primary.vol[0], primary.vol[1], primary.step ?? 100);
  const certs = rand() < 0.3 ? [pick(primary.certs)] : [];
  const band = pick(BANDS);
  const name = companyName(BUYER_WORD[industry] ?? "Trading");

  const templates = [
    () => `We are ${name}, a ${industry.toLowerCase()} company based in ${city}. Looking for a reliable supplier of ${list(needs)}. Approx requirement ${qty(volume, primary.unit)} per month.${certs.length ? ` Vendor must be ${certs[0]} certified.` : ""} Our budget is ${band === "mid" ? "mid-range" : band}.`,
    () => `${name} (${city}) - ${industry}. Requirement: ${list(needs)}, around ${qty(volume, primary.unit)} monthly. ${certs.length ? `${certs[0]} certification mandatory. ` : ""}Looking for ${band === "premium" ? "top quality, price is secondary" : band === "budget" ? "the most competitive pricing" : "good quality at fair prices"}.`,
    () => `Hi, ${name} here from ${city}. Hum ${industry} sector mein kaam karte hain. Humein ${list(needs)} chahiye, roughly ${qty(volume, primary.unit)} har mahine.${certs.length ? ` ${certs[0]} certified supplier hi chahiye.` : ""} Budget ${band === "mid" ? "medium" : band} hai.`,
    () => `Procurement enquiry from ${name}, ${city}. Sector: ${industry}. We need ${list(needs)} on a recurring basis (${qty(volume, primary.unit)}/month).${certs.length ? ` Compliance: ${certs[0]}.` : ""}`,
  ];

  return {
    id: `B-${String(i + 1).padStart(3, "0")}`,
    raw_text: pick(templates)(),
    _answer_key: {
      company_name: name,
      city,
      region,
      industry,
      categories_needed: cats.map((c) => c.name),
      products_needed: needs,
      monthly_volume: volume,
      unit: primary.unit,
      required_certifications: certs,
      budget_band: band,
      summary: `${industry} buyer in ${city} needing ${list(needs)}.`,
    },
    _truth: { product_ids: items.map((x) => x.id) },
  };
}

function makeSeller(i) {
  const primary = CATS[i % CATS.length]; // every category gets 3-4 sellers
  const others = CATS.filter((c) => c !== primary && c.unit === primary.unit);
  const cats = rand() < 0.3 && others.length ? [primary, pick(others)] : [primary];
  const region = pick(REGIONS);
  const city = pick(CITIES[region]);
  const served = rand() < 0.3 ? ["Pan-India"] : [region, ...pickN(REGIONS.filter((r) => r !== region), Math.floor(rand() * 3))];
  const items = cats.flatMap((c, k) => pickN(c.items, k === 0 ? 2 + Math.floor(rand() * 2) : 1));
  const offers = items.map((x) => x.offer);
  const industries = [...new Set(cats.flatMap((c, k) => pickN(c.industries, k === 0 ? 2 + Math.floor(rand() * 2) : 1)))];
  const certs = [...new Set(cats.flatMap((c) => pickN(c.certs, 1 + Math.floor(rand() * c.certs.length))))];
  const moq = between(primary.moq[0], primary.moq[1], primary.step ?? 100);
  const band = pick(BANDS);
  const name = companyName(primary.word);
  const servedText = served[0] === "Pan-India" ? "all over India" : `${list(served)} India`;

  const templates = [
    () => `${name}, ${city}. Manufacturer and supplier of ${list(offers)}. We serve ${list(industries)} clients across ${servedText}. MOQ ${qty(moq, primary.unit)}. Certified: ${list(certs)}. ${band === "premium" ? "Premium quality products." : band === "budget" ? "Most economical rates in the market." : "Competitive mid-range pricing."}`,
    () => `About us: ${name} is based in ${city} and makes ${list(offers)}. Key industries: ${list(industries)}. Delivery: ${servedText}. Minimum order ${qty(moq, primary.unit)}. Certifications - ${list(certs)}.`,
    () => `${name} (${city}) - hum ${list(offers)} banate hain. ${list(industries)} companies ko supply karte hain, ${servedText} delivery. MOQ ${qty(moq, primary.unit)}. ${list(certs)} certified.`,
  ];

  return {
    id: `S-${String(i + 1).padStart(3, "0")}`,
    raw_text: pick(templates)(),
    _answer_key: {
      company_name: name,
      city,
      region,
      regions_served: served,
      categories_offered: cats.map((c) => c.name),
      products_offered: offers,
      industries_served: industries,
      min_order_qty: moq,
      unit: primary.unit,
      certifications: certs,
      price_band: band,
      summary: `${city}-based supplier of ${list(offers)}.`,
    },
    _truth: { product_ids: items.map((x) => x.id) },
  };
}

export function run() {
  const buyers = Array.from({ length: BUYERS }, (_, i) => makeBuyer(i));
  const sellers = Array.from({ length: SELLERS }, (_, i) => makeSeller(i));
  const taxonomy = {
    categories: CATS.map((c) => ({ name: c.name, description: list(c.items.map((x) => x.offer)) })),
    industries: [...new Set(CATS.flatMap((c) => c.industries))].sort(),
    certifications: [...new Set(CATS.flatMap((c) => c.certs))].sort(),
    // The product dictionary: one entry per product type, with every name it goes by.
    products: CATS.flatMap((c) => c.items.map((x) => ({ name: x.aliases[0], aliases: x.aliases }))),
  };
  writeJson(config.paths.rawBuyers, buyers);
  writeJson(config.paths.rawSellers, sellers);
  writeJson(config.paths.sampleTaxonomy, taxonomy);
  console.log(`Wrote ${buyers.length} buyers and ${sellers.length} sellers across ${CATS.length} categories to ${path.relative(process.cwd(), path.dirname(config.paths.rawBuyers))}/`);
  console.log(`\nExample buyer:  ${buyers[2].raw_text}`);
  console.log(`Example seller: ${sellers[0].raw_text}`);
}

if (isMain(import.meta.url)) run();
