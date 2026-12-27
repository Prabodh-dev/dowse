# 0005: Hybrid search and the folder watcher

Status: proposed. The rule in Part A was written and committed before any hybrid result existed. The measurements, the decision, the design of the watcher and what was not measured are added in later commits of this branch and do not change the rule.

## Why this record exists

Phase 3 adds two things to dowse.

1. **Hybrid search.** Keyword search finds exact words, semantic search finds meaning. Both work today as separate modes. Combining their rankings may give one list that is good for both kinds of query, but that is a claim to test, not to assume, and the default mode of `dowse search` changes only if the numbers support it.
2. **A watcher.** `dowse watch` keeps the index current while it runs. This part has no measured decision; it is a design, and the design is written down after it is built.

## Part A: hybrid search

### What is compared

The evaluation of Phase 2 is reused as it is: the 126 queries in `eval/queries.json` (not changed since they were first committed), the same pinned corpus, the selected chunk setting (45, 72, 12, 560, see 0004), and the default model `minilm` (q8). Every system answers every query with a ranked list of files, a file being ranked by its best chunk, and the metrics are Recall@1, @5, @10 and MRR@10 per query, as in 0003.

Systems:

- `keyword (all words)`: BM25, every word of the query must match. This is what `dowse search` does today.
- `keyword (any word)`: BM25, a chunk matches if it has at least one of the words.
- `semantic`: `minilm` q8, cosine similarity.
- the four hybrid variants below.

### Hybrid variants (fixed now, none is added after the results are seen)

All four use reciprocal rank fusion. A chunk that a retriever ranked at position `r` (1 is the best) gets `1 / (k + r)` from that retriever; the scores of the retrievers are added. The inputs are the top 50 chunks of the keyword retriever and the top 50 chunks of the semantic retriever, fused at the chunk level. The fused chunks are then grouped by file (the best fused chunk represents its file, and files are ordered by that chunk), because the labels are per file.

| Label        | Keyword leg | k   |
| ------------ | ----------- | --- |
| `rrf-and-60` | all words   | 60  |
| `rrf-and-20` | all words   | 20  |
| `rrf-or-60`  | any word    | 60  |
| `rrf-or-20`  | any word    | 20  |

The evaluation calls the same code the command line calls (`src/search/hybrid.ts`, built to `dist/`), so that what is measured is what ships.

### The rule (fixed before any hybrid measurement)

Hybrid becomes the default mode of `dowse search` (when a model is installed and embeddings exist) if, for the selected variant, all three of these hold on the 126 queries:

1. hybrid MRR@10 over ALL queries is not worse than the better of keyword and semantic;
2. hybrid is not worse than semantic on the "lexical" queries;
3. hybrid is not worse than keyword on the "paraphrase" queries.

"Not worse" means that the 95 percent paired bootstrap interval of the difference (hybrid minus the other system, same queries, 10,000 resamples, the generator and code of `eval/stats.mjs`) contains zero or lies entirely above zero. In other words, the upper end of the interval is zero or more.

If no variant satisfies the three conditions, the default stays what it is today (keyword), and hybrid is available with `--mode hybrid`. The README and this record then say so plainly.

### How the words of the rule are applied

These are decisions about the wording, taken before the measurement, so that nothing is decided after seeing a number.

- **Which keyword system.** "Keyword" in the three conditions is the BM25 system with the same word mode as the keyword leg of the variant being judged: `keyword (all words)` for the two `and` variants and `keyword (any word)` for the two `or` variants. The comparison with the other keyword mode is printed for information and does not decide.
- **"The better of keyword and semantic"** is the one with the higher mean MRR@10 over all queries, for the whole set of 126.
- **Which variants are eligible.** Only variants that satisfy all three conditions. If there is none, hybrid is not the default.
- **Which eligible variant.** The one with the highest MRR@10 over all queries. Every eligible variant whose paired difference from it has an interval that contains zero is treated as tied with it. Among the tied ones the choice is made by the fewest degrees of freedom: `all words` before `any word`, then `k=60` before `k=20`.
- **Lexical and paraphrase.** The `kind` field of each query, as in 0003 (66 lexical, 60 paraphrase). Their metrics are reported separately for every system, with intervals.
- **Depth.** Candidates are the top 50 chunks of each retriever; the metrics read the top 10 files of the fused and grouped list, as for every other system.
- **One run.** One evaluation run per system on the selected chunk setting. The numbers are from one run; the bootstrap measures the spread over queries, not over repeated runs.

### What is only measured, not decided

- **The cost of one hybrid search in a fresh process** (`eval/cold-start.mjs`, 1,000, 10,000 and 50,000 chunks, real command, median of runs, with the machine described), reported next to keyword and semantic. No threshold: it is reported as it is.
- **Recall@1, @5, @10 with intervals** for every system, split into all, lexical and paraphrase queries.

## Part B: the watcher

No measured rule. The design (how events are used, the single per-path decision shared with the crawler, the lock, the fallback for bursts and lost events) is described in the sections added after the code is written, with what was tested on a real file system and what was not.

## Measurements, decisions and what was not measured

Added in later commits of this branch.
