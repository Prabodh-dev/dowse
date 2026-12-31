# 0007: Performance at scale

Status: proposed. This part (the question, the plan and the rule) was written and committed before any benchmark code. The results, the outcome of the rule and what was built are added at the end, in later commits of the same branch, and do not change the rule.

## The question

Earlier records measured one search on small indexes: [0003](0003-embeddings-and-evaluation.md) and [0005](0005-hybrid-search-and-watch.md) report 0.29 s, 0.33 s and 0.50 s for a semantic search at 1,000, 10,000 and 50,000 chunks, measured with random stand-in vectors. They chose a flat (exact) vector index because at those sizes the scan is a small part of the cost. Nothing has been measured above 50,000 chunks, on Windows or macOS, or with text and vectors that look like a real index.

The question of this phase: **how big can an index get before a fresh-process search stops being fast, which part of the search is the cost at that size, and does anything in the search path need to change?**

## What will be measured

All of it with the real built command line, from a documented command, with the raw results committed.

1. **Fresh-process search time** in keyword, semantic and hybrid mode at 1,000, 10,000, 50,000, 100,000, 250,000 and 500,000 chunks (CI runs up to 100,000 for semantic and hybrid and up to 250,000 for keyword). Each size and mode: 3 warm-up runs that are discarded, then at least 30 timed runs, rotating through a fixed list of at least 20 queries. Per cell: median, 95th percentile, minimum, maximum, number of runs, and a flag "unstable" when the interquartile range is above 20 percent of the median. The same queries in one process that keeps the store open (the warm case).
2. **The phases of one search**: process start, imports, model load, query embedding, reading the vectors out of SQLite, the scan, and output, at each size, so the largest phase is visible.
3. **Index speed** with the real model on the real corpus (the Django and Flask documentation of the eval, about 14,000 chunks): total time and chunks per second with 1, 2 and 4 embedding workers (capped at the cores); the cost of re-indexing one changed file in a 50,000 chunk index; the time from saving a file until `dowse search` finds it, for a text file and for a PDF, with the watcher.
4. **Sizes**: database bytes per chunk with and without vectors, bytes per chunk of vector data, peak resident memory of a fresh search and of the watcher at each size.
5. **Install**: installed size and time of `npm install` of the packed tarball, with and without `ONNXRUNTIME_NODE_INSTALL=skip`, the model download size, and the time to the first search.
6. Optionally, `ripgrep` as a baseline for exact-word search over the same files, labelled as a different kind of tool, only if it installs from the package registry with no install script on all three CI systems.

**Data.** The text of the large indexes is made by recombining sentences sampled from the real corpus, so vocabulary and word frequencies stay realistic and no chunk is a copy of another. The vectors are the real MiniLM vectors of the real chunks, and larger sets are made by sampling them with a small seeded perturbation, renormalised to unit length. These vectors are **derived**. The time of an exact scan does not depend on the values; the recall of an approximate index would. Everything is seeded. The results say which numbers come from derived data and which from real data.

## The rule (fixed before any measurement)

**Budget.** A fresh-process `dowse search` (a new process, a warm operating system file cache) takes at most **1.0 s at the median** in the default hybrid mode and in semantic mode, at **100,000 chunks**, on every system measured (Linux, Windows and macOS CI machines). 100,000 chunks is about 7 times the real documentation corpus used in the eval and about a hundred thousand pages of notes: the "large personal folder" target. Keyword mode has the same budget at **250,000 chunks**.

What follows applies in order.

1. **If the budget is met everywhere:** build nothing in the search path. Document the measured numbers and the size at which each mode first crosses 1.0 s.
2. **If it is missed and the largest phase is reading the vectors out of SQLite:** implement a vector cache file: binary vectors next to the database, written by the indexer, validated against the database before use, rebuilt when stale or damaged. SQLite stays the single source of truth. Writes are crash safe (a temporary file, then a rename). A corrupt or mismatched cache is ignored and rebuilt, never trusted. Measure before and after. Keep it only if it improves the median at 100,000 chunks by at least **25 percent on every system**.
3. **If it is still missed and the scan itself is above 250 ms at 100,000 chunks:** evaluate an approximate index (HNSW) as an experiment only. It is eligible only if it is pure JavaScript or WebAssembly (no install script, no native addon, a permissive license, small, and the rule of 0006 for dependencies), reaches **recall@10 of at least 0.98** against the flat index on real embeddings, and its build time and memory are reported. Otherwise it is not added.
4. **If the model load is the largest remaining phase:** no background server is built in this phase. The number is reported and the decision is left to the maintainer.
5. Whatever is built goes in its own commit with the before and after numbers in the commit body, and this record is updated at the end with what the rule chose.

"Median" is the median of at least 30 timed runs after 3 discarded warm-ups. "Every system" means the CI machine of each of the three systems; a system whose result is flagged unstable is reported as such and does not decide a case where the other two agree, unless a second run on it settles it.

## What this record does not decide

The embedding model, the chunk size, the ranking and the file formats are not in question here, and are not changed by it.

## Results

Added after the measurements. The rule above was not changed. Every number comes from `bench/results/linux-sandbox.json` and is in [BENCHMARKS.md](../../BENCHMARKS.md) with its spread; the machine is a 4-core Xeon at 2.30 GHz with 16 GiB of RAM, Linux 6.18, Node.js 22.23.5. The indexes are derived from the real corpus (14,178 chunks of the Django and Flask documentation, real MiniLM vectors, sampled with a seeded perturbation to make larger sets); the scan time does not depend on the vector values, but nothing here says anything about the recall of an approximate index.

Fresh-process search, median of 30 runs after 3 discarded ones (p95 in brackets), milliseconds:

| Chunks  | keyword             | semantic      | hybrid        |
| ------- | ------------------- | ------------- | ------------- |
| 1,000   | 66 (78)             | 286 (307)     | 278 (292)     |
| 10,000  | 68 (73)             | 308 (331)     | 303 (331)     |
| 50,000  | 71 (85)             | 455 (470)     | 472 (498)     |
| 100,000 | 81 (100)            | 640 (661)     | 652 (678)     |
| 250,000 | 94 (136)            | 1,238 (1,269) | 1,217 (1,241) |
| 500,000 | 103 (187, unstable) | 2,131 (2,202) | 2,208 (2,271) |

The steps of a semantic search (milliseconds, median of 5 fresh processes):

| Chunks  | model load | reading the vectors from SQLite | scan |
| ------- | ---------- | ------------------------------- | ---- |
| 10,000  | 163        | 33                              | 13   |
| 100,000 | 163        | 310                             | 53   |
| 250,000 | 159        | 856                             | 125  |
| 500,000 | 156        | 1,621                           | 235  |

Below about 50,000 chunks the model load (about 160 ms, plus about 30 ms of process start) is the largest step; at 50,000 it equals the time to read the vectors (157 ms), and above that, reading the vectors out of SQLite is. The scan is the smallest of the three and grows in step with the size (53 ms at 100,000 chunks, under the 250 ms line of the rule). Once everything is loaded, a query takes 50 ms at 100,000 chunks in a process that keeps the store open.

### What the rule chose

**On the Linux sandbox the budget is met in every mode, so nothing was built in the search path.** At the size the rule names the worst median is 81 ms for keyword search at 100,000 chunks (and 94 ms at 250,000), 640 ms for semantic search and 652 ms for hybrid search, both at 100,000 chunks. Keyword search never crosses 1.0 s in the sizes measured (up to 500,000 chunks). Semantic and hybrid search first cross 1.0 s at 250,000 chunks, the next size measured after 100,000 (1,238 ms and 1,217 ms); the crossing lies between 100,000 and 250,000 and was not narrowed down. At the budget size reading the vectors is 54 percent of the summed steps (310 of 575 ms), so if a system misses the budget the second branch of the rule (the vector cache) is the one that applies, not the approximate index: the scan is 53 ms, far under 250 ms.

**What is not decided here.** The rule asks for Windows and macOS CI machines too. Their numbers come from the `Benchmarks` workflow, which runs on a pull request or by hand, and were not available when this record was written, so the outcome above is for Linux only. If a CI machine misses 1.0 s at 100,000 chunks, the vector cache described in the rule is the next commit, with a measurement before and after, and is kept only if it improves the median at 100,000 chunks by 25 percent on every system.

### Other numbers (all in BENCHMARKS.md)

- The database takes about 2.9 KiB per chunk, of which 1,536 bytes are the vector (384 floats of 4 bytes) and about 0.86 KiB is text and the full-text index.
- Peak memory of a fresh semantic search: 183 MiB at 1,000 chunks, 373 MiB at 100,000 and 980 MiB at 500,000.
- Indexing the real corpus (353 files, 14,178 chunks, real model): 246 s with 1 worker (58 chunks/s), 133 s with 2, 80 s with 4 (177 chunks/s).
- After one file changed in an index of 50,000 chunks, `dowse index` took about 0.8 s and embedded the 22 to 30 chunks of that file; with nothing changed it took 0.46 s.
- With the watcher running, a new text file was found by `dowse search --mode keyword` after about 0.54 s and a PDF after about 0.53 s, measured by polling with a full search (resolution about 0.1 s).
- Installing the tarball took 14 s and 787 MiB, or 3.6 s and 515 MiB with `ONNXRUNTIME_NODE_INSTALL=skip`; the model is 22.6 MiB; the first search after a fresh install was about 0.3 s.

### What was not measured

A cold file cache, spinning disks, other models, concurrent searches, Windows and macOS (pending the workflow), searches with `--path`, and PDF and Word files at scale. The recall of any approximate index was not measured, because none was built.

## After the vector cache

[0008](0008-vector-cache.md) built the vector cache the rule asked for, and kept it. This section adds the numbers with the cache on; the rule and the results above are unchanged. The medians and steps are from the interleaved block (60 pairs) of `bench/results/ci-ubuntu.json`, `ci-windows.json` and `ci-macos.json`, at 100,000 chunks:

| System  | Mode     | Median with the cache at 100,000 chunks (ms) | Budget (ms) | Largest step with the cache (ms) |
| ------- | -------- | -------------------------------------------- | ----------- | -------------------------------- |
| Ubuntu  | semantic | 709.7                                        | 1000 (met)  | modelLoad 335.7                  |
| Ubuntu  | hybrid   | 709.3                                        | 1000 (met)  | modelLoad 329.2                  |
| Windows | semantic | 791.0                                        | 1000 (met)  | modelLoad 387.8                  |
| Windows | hybrid   | 791.0                                        | 1000 (met)  | modelLoad 395.6                  |
| macOS   | semantic | 413.3                                        | 1000 (met)  | modelLoad 170.1                  |
| macOS   | hybrid   | 370.3                                        | 1000 (met)  | modelLoad 164.5                  |

**The budget is met on all three systems in both modes**, with the cache on (Windows, which missed it, is at 791 ms). The largest step of a search is now the model load on every system, ahead of reading the vectors and the scan. As the rule says for that case, **no background server is built in this phase**; the number is reported here and whether to do anything about it is left to the maintainer.
