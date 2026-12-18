// Product-level matching: the two search methods from the design.
//   1. Exact dictionary: "haldi" and "turmeric powder" are the same product type.
//   2. Vector search: one vector PER PRODUCT, so a seller's other products
//      don't blur the match (one vector per company did that).

/** Lowercase, drop punctuation, and singularize each word ("Flip-top caps" -> "flip top cap"). */
export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((w) => {
      if (w.length <= 3) return w;
      if (w.endsWith("ies")) return `${w.slice(0, -3)}y`;
      if (/(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
      if (w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
      return w;
    })
    .join(" ");
}

/**
 * The part of a phrase that names the product: "flip-top caps for shampoo bottles"
 * is about caps, not bottles. Used only by the dictionary match.
 */
export function productHead(phrase) {
  return normalize(String(phrase).split(/\s+(?:for|to be used in|used in|meant for)\s+/i)[0]);
}

/** Maps product phrases to dictionary product types. */
export class ProductDictionary {
  /** @param {{name: string, aliases: string[]}[]} entries */
  constructor(entries = []) {
    this.terms = []; // [normalized alias, product type name]
    for (const e of entries) {
      for (const alias of new Set([e.name, ...(e.aliases ?? [])])) {
        const term = normalize(alias);
        if (term) this.terms.push([term, e.name]);
      }
    }
  }

  get size() {
    return new Set(this.terms.map(([, name]) => name)).size;
  }

  /** Product types whose alias appears as whole words in the phrase's head. */
  typesOf(phrase) {
    const head = ` ${productHead(phrase)} `;
    const found = new Set();
    for (const [term, name] of this.terms) if (head.includes(` ${term} `)) found.add(name);
    return [...found];
  }
}

/**
 * In-memory vector index with the same shape as a Qdrant collection
 * (upsert points with a payload, search by vector with a score threshold).
 * At a few thousand products a full scan takes milliseconds; swap this class
 * for a Qdrant client when you have hundreds of thousands.
 */
export class ProductIndex {
  constructor() {
    this.points = [];
  }

  /** @param {{vector: number[], payload: object}[]} points */
  upsert(points) {
    this.points.push(...points);
  }

  get size() {
    return this.points.length;
  }

  /** Points with cosine similarity >= minScore, best first (vectors are normalized). */
  search(vector, { minScore = 0, limit = Infinity } = {}) {
    const hits = [];
    for (const p of this.points) {
      let score = 0;
      for (let i = 0; i < vector.length; i++) score += vector[i] * p.vector[i];
      if (score >= minScore) hits.push({ score, payload: p.payload });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
