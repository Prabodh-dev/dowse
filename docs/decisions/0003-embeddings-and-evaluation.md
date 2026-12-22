# 0003: Embeddings, vector search and the model comparison

> Update, Phase 2b: the chunk size chosen in this record (30 to 50 words) was measured again against larger settings and replaced by 45 to 72 words with at most 560 characters, and the choice of runtime (transformers.js and its install cost) was measured against two alternatives. Both are in [0004](0004-embedding-runtime-and-chunks.md). The evaluation, model comparison and timings below are for the 30 to 50 word setting and are still correct as measurements of it; they are also the `w30` row of 0004's tables, re-run in Phase 2b.

Status: proposed. Numbers marked "sandbox" come from one Linux virtual machine (4 logical cores, Intel Xeon at 2.30 GHz, Node 22.23.5), not from GitHub-hosted runners. Nothing here was measured on Windows or macOS. The `Eval` and `Model` workflows exist to repeat the measurements and checks on CI machines; their results are not in this record yet.

## What was built

- `Embedder` interface (`src/embed/types.ts`): `embed(texts, kind)` returns unit-length `Float32Array` vectors of one fixed dimension; it also reports `modelId`, `dtype` and `dimension`, and has `close()`. `kind` is `document` or `query`, because `bge-small` wants a prefix on queries only.
- The real implementation uses `@huggingface/transformers` 4.3.x (kept after the measurement in 0004; its install cost on Linux x64 is described in the README) with `dtype: q8`, mean pooling for `minilm` and CLS pooling for `bge-small`, normalised output, and a 256-token cap. It is loaded with a dynamic `import()` and only when something is embedded, so keyword-only use never loads the ONNX runtime. `pnpm verify:pack` checks this on the installed package by recording every native addon a keyword-only run loads.
- It always loads from `<data folder>/models/<model>/q8/`. `env.allowRemoteModels` is false and `local_files_only` is true, so a missing file is an error and never a download.
- Indexing uses a pool of worker threads (`src/embed/pool.ts`, `worker.ts`), one single-threaded ONNX session per worker, as in the Phase 0 spike. The default is `min(4, cpus - 1)`, at least 1; `DOWSE_WORKERS` overrides it. A search query is embedded in the main thread. The pool is closed on success, on error and when Ctrl+C is pressed (the first Ctrl+C stops after the current group of chunks, the second quits at once).
- `FakeEmbedder` (`src/embed/fake.ts`) hashes words into 16 buckets. All unit and integration tests use it, so `pnpm test` needs no model and no network.

## Why a pinned manifest and our own downloader

`src/model/manifest.ts` pins each model to a Hugging Face commit and lists every file with its size and sha256. `src/model/download.ts`, the only file allowed to use the network, writes each file under a temporary name, checks size and hash and renames only after both match; on any failure the temporary file is deleted and the marker file that makes a model count as installed is not written. A redirect is followed by hand, each hop must be https, and a response bigger than the manifest says is cut off.

The alternative was to let the library fetch models itself. That would make every `dowse index` a possible network call, would take the revision from a branch name, and would verify nothing. With a pinned manifest the user sees exactly what will be fetched before it happens.

Where the hashes came from: the Hugging Face file metadata (`/api/models/<repo>/tree/<revision>`). For the model file the metadata has the LFS sha256. For the small files it has only a Git blob sha1, so `scripts/pin-model.mjs` downloads each file, checks the blob sha1 against the metadata (and the LFS sha256 where there is one), and records the sha256 it computed itself. All ten files passed. The same files were later downloaded through `dowse model download` and passed the check in the program.

## Schema version 2

Migration 2 (tested against a version 1 database that already holds data) adds:

- `vectors(chunk_id PRIMARY KEY REFERENCES chunks ON DELETE CASCADE, model_id, dtype, dim, vector BLOB)` with the vector as little-endian float32;
- `meta(key, value)`, which records the model the index uses (`index_model`) and the chunker that made the chunks (`chunker`).

Deleting a chunk, a file or a folder deletes its vectors in the same transaction, through the cascade. Only the vectors of the index's model are kept. Switching model deletes all vectors first and embeds everything again; switching back does the same. I chose that over keeping vectors for both models because it can never mix them and the disk cost cannot grow without bound; the price is that switching back costs a full re-embedding.

Embedding is resumable: chunks are embedded in groups of 64 and each group is written in one transaction. A run that stops for any reason leaves only whole groups, and the next run embeds exactly the chunks without a vector (this is also how an index built with `--no-embed` is filled in later). A test simulates the interruption.

## Flat vector index, and why not HNSW yet

`FlatIndex` (`src/vector/flat.ts`) loads the vectors of the index's model into one `Float32Array`, computes the dot product with the query for every vector (equal to the cosine because the vectors are unit length) and keeps the best k in a small binary heap (`TopK`). Equal scores come out in ascending chunk id, so results are deterministic. A test compares it with a full sort on random vectors for several k, and another checks the heap's tie behaviour. The search code only sees the `VectorIndex` interface, so another index can replace it.

HNSW is not needed at these sizes. Phase 0 measured the same scan at 18 ms for 50,000 vectors on one thread (GitHub-hosted Linux). The measurements below show that at 50,000 chunks the scan is about 30 ms in the sandbox and that reading the vectors from SQLite costs more than the scan.

## Chunk size: 91 percent of the first chunks were too long

The models read at most 256 tokens. `eval/token-stats.mjs` runs dowse's own crawler, extractor and chunker and counts the MiniLM tokens of every chunk. With the Phase 1 settings (150 to 200 words) on the evaluation corpus (353 documentation files, 4,586 chunks), 4,171 chunks (91 percent) were over 256 tokens, with a median of 374; in this repository's own `src/` 77.5 percent and in `tests/` 95.5 percent were over. The model would silently have ignored the end of most chunks. That is far over the 5 percent I set as acceptable, so the settings changed (shares of chunks above 256 tokens):

| min, max, overlap words and max chars | corpus    | `src/`    | `tests/`  |
| ------------------------------------- | --------- | --------- | --------- |
| 150, 200, 25, 2400 (Phase 1)          | 91 %      | 77.5 %    | 95.5 %    |
| 60, 90, 15, 1000                      | 9 %       | 12.5 %    | 64 %      |
| 50, 75, 12, 800                       | 3.9 %     | 4.8 %     | 45.3 %    |
| 40, 60, 10, 700                       | 1.7 %     | 1.3 %     | 13.9 %    |
| **30, 50, 10, 600 (now)**             | **0.3 %** | **0.8 %** | **1.2 %** |

With the settings now in use the corpus gives 18,681 chunks with a median of 94 tokens and a 99th percentile of 227; the longest is 377. About 0.3 to 1.2 percent of chunks are still cut by the model, almost all of them dense code or tables. They are cut at the end; nothing is dropped from the middle. I chose the last row because the dense test code needed it to get near 1 percent, at the price of about four times as many chunks as before. (`eval/results/linux-sandbox-token-stats.json`.)

The chunker now has an id built from its settings. If the stored id differs from the current one, `dowse index` reads every file again, so old indexes follow the new settings (a test covers it). The keyword results change too: passages are shorter, so line ranges are narrower. This changes what 0002 said about chunk size.

## What one search costs in a fresh process

Each `dowse search --mode semantic` is a new process. `eval/cold-start.mjs` builds an index with synthetic random unit vectors (1,000, 10,000 and 50,000 chunks; the vectors are synthetic, the query is embedded by the real `minilm` q8 model), runs the real command 7 times after one warm-up run, and runs the same steps by hand in a fresh process, timing each. Medians, sandbox, in milliseconds:

| Chunks | Whole command (wall) | Process start | Import modules | Model load | Query embedding | Read vectors from SQLite | Scan | Output |
| ------ | -------------------- | ------------- | -------------- | ---------- | --------------- | ------------------------ | ---- | ------ |
| 1,000  | 293                  | 18.8          | 1.8            | 185.7      | 6.3             | 9.1                      | 6.6  | 0.4    |
| 10,000 | 325                  | 18.9          | 1.8            | 183.5      | 6.3             | 45.4                     | 11.0 | 0.4    |
| 50,000 | 500                  | 20.5          | 1.8            | 188.2      | 6.4             | 196.7                    | 29.6 | 0.5    |

The phases add up to 229, 273 and 445 ms; the rest of the wall time is the command's own start-up work (argument parsing, opening the database, statistics) and process exit, which I did not time separately. Raw data: `eval/results/linux-sandbox-cold-start.json`.

My threshold for "clearly too slow" was one second, because below that a command line search does not feel broken. Nothing here is near it, so I did not build anything. Two ideas for later, only if bigger indexes or slower machines make it necessary (the decision is yours): a flat file with the vectors next to the database, so a search does not read them row by row (the read is 197 ms of the 500 at 50,000 chunks), and a background process that keeps the model and the vectors loaded (that removes the 185 ms model load as well). Windows and macOS are not measured; Phase 0 saw slower model loads there (Windows 203 ms, macOS 137 ms on the CI machines for MiniLM q8, against 127 ms on Linux).

## Indexing speed

Embedding the 18,681 chunks of the evaluation corpus with 3 workers (the default on 4 cores), sandbox, one run each:

| Model (q8) | Chunks per second | Time  |
| ---------- | ----------------- | ----- |
| minilm     | 161.9             | 115 s |
| bge-small  | 89.3              | 209 s |

Phase 0 measured 66.7 chunks per second for `minilm` q8 with 4 workers on a GitHub-hosted Linux runner, with 200-word chunks cut to 256 tokens. The chunks are very different now (mean 100 tokens, against 256), so chunks per second cannot be compared directly. Tokens per second can: about 16,300 now (161.9 × 100.5) against about 17,100 then (66.7 × 256). They are similar, on different machines. A second run of `dowse index` on the same corpus (interrupted with Ctrl+C at 768 chunks and then resumed) embedded the remaining 17,913 chunks at 167.4 chunks per second.

## Evaluation: which model, and is semantic search better than keyword search?

The Phase 0 check (12 pairs) could not separate the models. This check is bigger, still small.

**Corpus.** 353 documentation files from two pinned releases: Django 6.1.4 (280 `.txt` files from `docs/`, without `docs/releases/`) and Flask 3.1.3 (73 `.rst` files, without the changelog, licence and contributing pages). Source: the source distributions on PyPI, pinned by sha256 (`eval/sources.mjs`). The archive is a release, not a commit; I could not look up the release commits because GitHub access in the sandbox is limited to this repository. Licence: BSD-3-Clause for both (the `LICENSE` file inside each archive covers the documentation). The corpus is not committed; `eval/fetch-corpus.mjs` downloads it and checks the hashes, and the `Eval` workflow does that on CI. 18,681 chunks.

**Queries.** 126 queries, 66 labelled "lexical" (the query uses words that appear in the answer) and 60 "paraphrase" (the query describes the idea in other words), in `eval/queries.json`, each with the file or files that answer it (1 to 4 files). I wrote all of them and all the labels myself, as the same person who wrote the retrieval code, before running any system on the corpus; the file was committed (`b405489`) before the first run and has not been changed since. A check that every label file exists and contains an evidence word was part of writing the file, not a result. The labels are at file level and I did not read every file to find all the files that could answer a query, so a system that returns another file that also answers is scored as wrong. That hurts every system, probably the semantic ones more.

**What the paraphrase set really is.** After the run I computed how many of a query's words of four letters or more appear in the text of its relevant files: 98.6 percent for the lexical queries and 73.5 percent for the paraphrase queries. So the paraphrase queries are not free of shared words; they are "less lexical", not "no overlap". The numbers below describe these queries, not paraphrase search in general.

**Systems.** (1) dowse keyword search as it is (every word must match: BM25 over FTS5 with AND). (2) The same BM25 with "any word" matching (OR), added because AND is a poor baseline for queries written as sentences; I decided on this before the run. (3) `minilm` q8. (4) `bge-small` q8. The semantic systems ran through dowse's own indexing and search code. A file is ranked by its best chunk. `MiniLM fp32` was not run.

**Metrics.** Recall@k is the share of a query's relevant files found in the top k files, averaged over queries; MRR@10 is the average of 1 over the rank of the first relevant file in the top 10. Intervals are 95 percent percentile bootstrap intervals over queries (10,000 resamples, seeded). Differences between two systems are paired over the same queries; "not distinguishable" means the interval of the difference contains 0.

All 126 queries (mean, 95 % interval):

| System                                 | Recall@1         | Recall@5         | Recall@10        | MRR@10           |
| -------------------------------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| BM25, all words (dowse keyword search) | 0.10 (0.05-0.15) | 0.13 (0.08-0.19) | 0.13 (0.08-0.19) | 0.14 (0.09-0.21) |
| BM25, any word                         | 0.37 (0.30-0.45) | 0.67 (0.59-0.74) | 0.74 (0.67-0.81) | 0.56 (0.49-0.64) |
| MiniLM q8                              | 0.44 (0.37-0.52) | 0.73 (0.66-0.80) | 0.84 (0.78-0.89) | 0.67 (0.60-0.74) |
| bge-small q8                           | 0.43 (0.35-0.50) | 0.76 (0.69-0.83) | 0.81 (0.74-0.87) | 0.67 (0.60-0.74) |

Lexical queries (66):

| System                                 | Recall@1         | Recall@5         | Recall@10        | MRR@10           |
| -------------------------------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| BM25, all words (dowse keyword search) | 0.19 (0.11-0.28) | 0.26 (0.16-0.36) | 0.26 (0.16-0.36) | 0.28 (0.18-0.39) |
| BM25, any word                         | 0.59 (0.48-0.70) | 0.97 (0.94-0.99) | 0.99 (0.98-1.00) | 0.81 (0.74-0.88) |
| MiniLM q8                              | 0.64 (0.54-0.74) | 0.95 (0.90-0.99) | 0.98 (0.95-1.00) | 0.85 (0.78-0.91) |
| bge-small q8                           | 0.61 (0.51-0.71) | 0.98 (0.94-1.00) | 0.98 (0.95-1.00) | 0.85 (0.78-0.91) |

Paraphrase queries (60):

| System                                 | Recall@1         | Recall@5         | Recall@10        | MRR@10           |
| -------------------------------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| BM25, all words (dowse keyword search) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) | 0.00 (0.00-0.00) |
| BM25, any word                         | 0.13 (0.06-0.21) | 0.33 (0.23-0.43) | 0.47 (0.36-0.58) | 0.29 (0.20-0.38) |
| MiniLM q8                              | 0.23 (0.14-0.32) | 0.48 (0.37-0.59) | 0.68 (0.58-0.78) | 0.48 (0.38-0.58) |
| bge-small q8                           | 0.22 (0.14-0.31) | 0.53 (0.42-0.63) | 0.61 (0.51-0.72) | 0.48 (0.38-0.59) |

Paired differences (Recall@5 and MRR@10, mean difference and 95 % interval):

| Pair                          | Queries    | Recall@5                                   | MRR@10                                     |
| ----------------------------- | ---------- | ------------------------------------------ | ------------------------------------------ |
| bge-small minus minilm        | all        | +0.03 (-0.03 to 0.09), not distinguishable | +0.00 (-0.05 to 0.05), not distinguishable |
| bge-small minus minilm        | lexical    | +0.02 (-0.01 to 0.07), not distinguishable | -0.00 (-0.05 to 0.05), not distinguishable |
| bge-small minus minilm        | paraphrase | +0.04 (-0.07 to 0.16), not distinguishable | +0.00 (-0.10 to 0.10), not distinguishable |
| minilm minus BM25 any word    | all        | +0.06 (0.00 to 0.13), different            | +0.11 (0.03 to 0.19), different            |
| minilm minus BM25 any word    | lexical    | -0.02 (-0.07 to 0.03), not distinguishable | +0.04 (-0.05 to 0.13), not distinguishable |
| minilm minus BM25 any word    | paraphrase | +0.15 (0.04 to 0.27), different            | +0.19 (0.07 to 0.32), different            |
| bge-small minus BM25 any word | paraphrase | +0.20 (0.08 to 0.31), different            | +0.20 (0.07 to 0.32), different            |
| minilm minus BM25 all words   | all        | +0.60 (0.52 to 0.67), different            | +0.53 (0.45 to 0.61), different            |

Raw per-query results: `eval/results/linux-sandbox-eval-results.json`. Run on the sandbox only; the `Eval` workflow repeats it on a GitHub-hosted runner.

**What this says, and what it does not.**

- `minilm` and `bge-small` cannot be told apart on these 126 queries, overall or in either group. The intervals of their differences all contain zero, and they are wide (for paraphrase queries, about plus or minus 0.1 on Recall@5). A real difference of a few points could be hiding in them.
- On the queries that share their words with the answer, "any word" BM25 and both models are all near the ceiling (Recall@5 0.95 to 0.98) and not distinguishable. Semantic search is not better there, as expected.
- On the paraphrase queries both models beat "any word" BM25 clearly (MRR@10 about 0.48 against 0.29), and dowse's keyword search, which needs every word, finds none of them. Even so, the best system finds the right file in the top 5 for only about half of them (0.48 to 0.53). Semantic search helps; it does not solve it.
- Much of the gap between dowse's keyword mode and the others comes from AND matching on queries written as sentences ("write a custom management command" needs every word, including "write" and "a", to appear in one chunk). A keyword user who types two or three distinctive words would do better than these numbers show. Hybrid ranking is the planned next step.
- These are documentation files in English from two Python projects, 126 queries by one writer. They say little about notes, source code or other languages.

## Decision

The default model stays `minilm` q8. The numbers do not show that `bge-small` is better, so I kept the model that is smaller to download (22.6 against 33.1 MiB), loads faster in Phase 0 and indexed 1.8 times faster here (161.9 against 89.3 chunks per second). If a later, larger evaluation shows a real gap for `bge-small`, the manifest already supports switching.

## What could not be measured

- Windows and macOS: nothing here was run on them. The `Model` workflow (real model, offline check) and the `Eval` workflow are the first runs there and on a GitHub-hosted Linux runner.
- `MiniLM fp32` was not evaluated.
- Index sizes above 50,000 chunks and a cold disk (the operating system's file cache was warm in every timing).
- The labels were not checked by a second person.
