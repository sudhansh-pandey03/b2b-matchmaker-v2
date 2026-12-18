# B2B Matchmaker v2 (product-level matching)

Matches buyers with sellers and schedules meetings (5 buyers per seller) without
hallucinations. The LLM reads, scores and writes. Code finds, counts and schedules.

v2 matches **product to product** instead of company to company. A buyer and a
seller meet only if a product the buyer needs matches a product the seller sells.
Being in the same category is not enough.

```
raw signup text ──► 1 taxonomy + product dictionary (LLM, once) ──► 2 extract profiles (LLM, strict JSON)
   ──► 3 embed every product separately (local model)
   ──► 4 search: exact dictionary + vector search; drop category-only pairs; hard rules
   ──► 5 AI reads both product lists, scores 0-100 (top 15 per seller, can only pick given ids)
   ──► 6 bands + fair allocation (min-cost flow) + clash-free time slots
   ──► 7 briefs + invite emails (LLM, optional)
```

| Diagram step | File | LLM? |
|---|---|---|
| Embed seller products (one vector per product) | `src/03-embed.js`, index in `src/lib/products.js` | no (runs locally) |
| Build buyer product queries | `src/04-score.js` | no |
| Exact dictionary plus vector search | `src/lib/products.js`, `src/04-score.js` | no (dictionary built by the LLM in step 1) |
| Drop category-only hits, region / MOQ / certification rules | `src/lib/matching.js` | no |
| AI reads both company product lists, score 0-100 | `src/05-judge.js` | yes, one call per seller |
| Band: High priority / Recommended / Needs review | `src/lib/matching.js`, `config.bands` | no |
| Fair meeting allocation + time slots | `src/06-assign.js` | no |

**Final score** = 60% AI score + 40% match score (product match strength and
coverage, plus industry and price fit). Bands: High priority 75+, Recommended
55+, Needs review 40+; below 40 is never a meeting. The optimizer first gives
every seller as many meetings as possible, then prefers the higher band, so a
"Needs review" meeting is booked only when that seller has nothing better. It is
flagged in the schedule; no person has to review anything.

**Vector index.** `ProductIndex` keeps the seller products in memory and has the
same shape as a Qdrant collection (upsert points with a payload, search with a
score threshold). A full scan of a few thousand products takes milliseconds. At
hundreds of thousands of products, replace that one class with a Qdrant client.

### v1 vs v2 on the same sample (300 buyers, 50 sellers, offline)

| | v1 (one vector per company) | v2 (one vector per product) |
|---|---|---|
| Meetings booked | 235 | 206 |
| Real product matches | 165 (70%) | 206 (100%) |
| Same category, wrong product | 70 | 0 |

v2 books fewer meetings because it leaves a slot empty rather than fill it with
a wrong product. Offline, the dictionary comes from the sample generator, so
treat 100% as a best case; in a real run the LLM builds the dictionary. Check any
schedule on sample data with `npm run eval:matches`.

## Setup

```powershell
npm install
copy .env.example .env    # then put your NVIDIA_API_KEY in .env
```

Get a free key at https://build.nvidia.com. The default model is `nvidia/nemotron-3.5-super-vl-120b-a12b`; set `NVIDIA_MODEL` in `.env` to use another one.

## Run

Free dry run (no LLM calls: uses the sample data's answer key and skips the AI step):

```powershell
npm run pipeline -- --offline
```

Real run:

```powershell
npm run pipeline
```

Every step skips work it already did, so re-running after adding companies only
processes the new ones. Each step prints its LLM token usage. For a cheap first
real run, set `SAMPLE_BUYERS=30` and `SAMPLE_SELLERS=6` in `.env`, delete `data/`,
then run `npm run data:sample` and `npm run pipeline`.

## Web app (localhost)

```powershell
$env:DATA_DIR="data-live"; npm run serve   # then open http://localhost:3001
```

Runs on port 3001, so v1 can stay on 3000. Shows the schedule by seller, with the matched products, score and band of every meeting, and the buyer list. The **+ Add company** tab has a form for a new buyer or seller: it writes a signup text into `raw/`, and **Run pipeline** extracts it with the LLM and reschedules everyone. Adding or deleting a buyer clears the AI scores, so every seller is scored again on the next run. The taxonomy and product dictionary stay frozen; a new product still matches through vector search. A company that names no product (only "pharmaceutical", say) cannot match anyone: the pipeline prints a warning for it.

## Ask questions

```powershell
npm run query -- seller S-001             # best buyers for a seller
npm run query -- buyer B-010              # best sellers for a buyer
npm run query -- pair S-001 B-010         # each product, its closest match, score and band
npm run query -- new seller "We make PET bottles in Surat, MOQ 3000 pcs"
npm run briefs -- S-001                   # meeting briefs + invite emails
```

Add `--rejected` to see why other companies were ruled out (category-only pairs are listed first).

## Use your own data

Put two files in `data/raw/`:

```json
[{ "id": "B-001", "raw_text": "everything you know about this buyer, as text" }]
```

`buyers.json` and `sellers.json`, same format. Join your form fields into
`raw_text`, any language. Delete the other files in `data/` and run `npm run pipeline`.

## Tune

All business rules are in `src/config.js`: meetings per seller, max meetings per
buyer (50 × 5 = 250 meetings for 300 buyers, so this cap decides who gets one),
the vector similarity cut-off for a product match (`productMatch.vectorMin`, 0.55),
score weights, how many candidates the AI sees, the band limits, time slots.

## Tests

```powershell
npm test
```

Checks the optimizer against brute force, the slot assignment, the hard rules,
the product dictionary and index, category-only dropping, the 0-100 bands, and
the LLM calls against a fake local API server (no cost).

## Going to production

- Store profiles in Postgres and product vectors in Qdrant or `pgvector` instead of JSON files.
- Send invites with the Google Calendar API or Cal.com.
- Record which meetings get accepted or lead to deals, and use that to tune the weights.
- On Windows the embedding model is cached in `~/.cache/transformers-js`
  (inside deep folders the default path is too long). Change it with `EMBED_CACHE_DIR`.
